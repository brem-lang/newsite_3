-- USD platform currency + PHP wallet top-ups at an admin-set rate.
-- Plan: USD-PRICING-PLAN.md (BidKita_USD_Pricing_Enhanced_Developer_Proposal).
--
-- Decisions (2026-12-05):
--   * Existing amounts are NOT converted: every stored number is read as USD
--     from now on (no data rewrite).
--   * One flat PHP fee per top-up, taken from the PHP paid before conversion:
--       USD credit = floor_to_cent((PHP paid - PHP fee) / PHP-per-USD rate)
--   * Rounding: always down to the cent, so a member is never over-credited.
--   * No second approval, no proof-of-payment upload.

/* 1. Site currency -------------------------------------------------------------------- */
alter table public.site_settings alter column active_currency set default 'USD';
update public.site_settings set active_currency = 'USD' where active_currency is distinct from 'USD';

/* 2. Top-up rate settings (on the global settings row, publicly readable for the preview) */
alter table public.site_settings
  add column if not exists topup_rate_php_per_usd numeric(12,4),
  add column if not exists topup_fee_php numeric(12,2) not null default 0,
  add column if not exists topup_min_php numeric(12,2) not null default 500,
  add column if not exists topup_max_php numeric(12,2) not null default 100000,
  add column if not exists topup_rate_updated_at timestamptz,
  add column if not exists topup_rate_updated_by uuid;

alter table public.site_settings drop constraint if exists site_settings_topup_rate_chk;
alter table public.site_settings add constraint site_settings_topup_rate_chk check (
  (topup_rate_php_per_usd is null or (topup_rate_php_per_usd >= 1 and topup_rate_php_per_usd <= 1000))
  and topup_fee_php >= 0
  and topup_min_php > 0
  and topup_max_php >= topup_min_php
  and topup_fee_php < topup_min_php
);

/* 3. Append-only history of rate / fee / limit changes -------------------------------- */
create table if not exists public.topup_rate_history (
  id uuid primary key default gen_random_uuid(),
  rate_php_per_usd numeric(12,4),
  previous_rate numeric(12,4),
  fee_php numeric(12,2) not null,
  min_php numeric(12,2) not null,
  max_php numeric(12,2) not null,
  changed_by uuid,
  changed_by_name text,
  created_date timestamptz not null default now()
);
alter table public.topup_rate_history enable row level security;
revoke all on public.topup_rate_history from anon, authenticated;
grant select on public.topup_rate_history to authenticated;
grant all on public.topup_rate_history to service_role;
drop policy if exists "topup_rate_history admin read" on public.topup_rate_history;
create policy "topup_rate_history admin read" on public.topup_rate_history
  for select to authenticated using (public.has_role(auth.uid(), 'admin'));
create index if not exists topup_rate_history_created_idx on public.topup_rate_history (created_date desc);

-- Rate fields can only change through the server action setTopupRate (service
-- role, no auth.uid()). A staff session editing site_settings directly cannot
-- change them, so every change goes through validation + the audit log.
-- Every change, whoever makes it, lands in topup_rate_history.
create or replace function public.guard_topup_rate()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if (new.topup_rate_php_per_usd, new.topup_fee_php, new.topup_min_php, new.topup_max_php)
     is not distinct from (old.topup_rate_php_per_usd, old.topup_fee_php, old.topup_min_php, old.topup_max_php) then
    -- Unchanged: keep the stamp as it was.
    new.topup_rate_updated_at := old.topup_rate_updated_at;
    new.topup_rate_updated_by := old.topup_rate_updated_by;
    return new;
  end if;

  if auth.uid() is not null then
    raise exception 'topup_rate_server_only: change the top-up rate from Admin > Payments'
      using errcode = 'insufficient_privilege';
  end if;

  new.topup_rate_updated_at := now();
  select coalesce(p.full_name, p.email) into v_name from public.profiles p where p.id = new.topup_rate_updated_by;
  insert into public.topup_rate_history (rate_php_per_usd, previous_rate, fee_php, min_php, max_php, changed_by, changed_by_name)
  values (new.topup_rate_php_per_usd, old.topup_rate_php_per_usd, new.topup_fee_php, new.topup_min_php,
          new.topup_max_php, new.topup_rate_updated_by, v_name);
  return new;
end; $$;
revoke all on function public.guard_topup_rate() from public, anon, authenticated;

drop trigger if exists guard_topup_rate on public.site_settings;
create trigger guard_topup_rate before update on public.site_settings
  for each row execute function public.guard_topup_rate();

/* 4. Ledger: currency + the PHP side of each top-up ----------------------------------- */
alter table public.wallet_transactions
  add column if not exists currency text not null default 'USD',
  add column if not exists paid_amount numeric(14,2),
  add column if not exists paid_currency text,
  add column if not exists fx_rate numeric(12,4),
  add column if not exists fee_amount numeric(14,2),
  -- Short, human-readable reference for receipts, emails and support.
  add column if not exists reference_code text
    default ('BK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)));

update public.wallet_transactions
   set reference_code = 'BK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))
 where reference_code is null;

create unique index if not exists wallet_transactions_reference_code_uniq
  on public.wallet_transactions (reference_code);

/* 5. Ledger is append-only ------------------------------------------------------------ */
-- Money fields never change once written. A pending row may only move to a
-- final status (confirmed / failed / cancelled); a final row never changes
-- status again and is never deleted. Mistakes are corrected with a new
-- adjustment or refund row.
-- Exceptions: test-mode rows (is_test), and an explicit DBA override:
--   set local bidkita.ledger_override = 'on';
create or replace function public.wallet_ledger_append_only()
returns trigger language plpgsql set search_path = public as $$
begin
  if coalesce(current_setting('bidkita.ledger_override', true), '') = 'on' then
    return coalesce(new, old);
  end if;

  if tg_op = 'DELETE' then
    if old.is_test then return old; end if;
    raise exception 'ledger_append_only: wallet transactions cannot be deleted (%). Add an adjustment instead.', old.id
      using errcode = 'insufficient_privilege';
  end if;

  if old.is_test then return new; end if;

  if (new.user_id, new.type, new.amount, new.currency, new.paid_amount, new.paid_currency,
      new.fx_rate, new.fee_amount, new.reference_code, new.auction_id, new.provider_txn_id)
     is distinct from
     (old.user_id, old.type, old.amount, old.currency, old.paid_amount, old.paid_currency,
      old.fx_rate, old.fee_amount, old.reference_code, old.auction_id, old.provider_txn_id) then
    raise exception 'ledger_append_only: amounts of wallet transaction % cannot be changed', old.id
      using errcode = 'insufficient_privilege';
  end if;

  if new.status is distinct from old.status and old.status <> 'pending' then
    raise exception 'ledger_append_only: wallet transaction % is already %', old.id, old.status
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end; $$;

drop trigger if exists wallet_ledger_append_only on public.wallet_transactions;
create trigger wallet_ledger_append_only before update or delete on public.wallet_transactions
  for each row execute function public.wallet_ledger_append_only();

/* 6. Capability: who may change the rate ---------------------------------------------- */
insert into public.admin_capabilities (key, label, category, min_level, sort_order) values
  ('fx.manage', 'Set the PHP top-up rate and fee', 'finance', 80, 135)
on conflict (key) do update
  set label = excluded.label, category = excluded.category,
      min_level = excluded.min_level, sort_order = excluded.sort_order;

insert into public.role_capabilities (role_id, capability_key, allowed)
select r.id, 'fx.manage', true
  from public.roles r
 where r.is_system = true and r.level >= 80
on conflict (role_id, capability_key) do nothing;
