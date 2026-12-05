-- USD platform currency + wallet top-ups in other currencies at admin-set rates.
-- Plan: USD-PRICING-PLAN.md (BidKita_USD_Pricing_Enhanced_Developer_Proposal).
--
-- Decisions (2026-12-05):
--   * Existing amounts are NOT converted: every stored number is read as USD
--     from now on (development data; prices are re-entered by hand).
--   * Several top-up currencies (PHP first). Each has its own rate (units per
--     $1), flat fee, min and max, all in that currency.
--   * Each manual payment method belongs to one currency.
--   * USD credit = floor_to_cent((amount paid - flat fee) / rate).
--   * No second approval, no proof-of-payment upload, no Stripe.

/* 1. Site currency -------------------------------------------------------------------- */
alter table public.site_settings alter column active_currency set default 'USD';
update public.site_settings set active_currency = 'USD' where active_currency is distinct from 'USD';

/* 2. Top-up currencies and their rates ------------------------------------------------- */
-- Publicly readable (members see the preview); written only by the server
-- action setTopupRate (service role), which validates and logs every change.
create table if not exists public.topup_rates (
  id uuid primary key default gen_random_uuid(),
  currency text not null unique check (currency ~ '^[A-Z]{3}$' and currency <> 'USD'),
  name text not null default '',
  -- Sign shown before amounts in this currency (₱, €, AED…); empty = the code.
  symbol text not null default '' check (char_length(symbol) <= 5),
  rate_per_usd numeric(18,6) check (rate_per_usd is null or (rate_per_usd > 0 and rate_per_usd <= 1000000)),
  fee numeric(14,2) not null default 0 check (fee >= 0),
  min_amount numeric(14,2) not null check (min_amount > 0),
  max_amount numeric(14,2) not null,
  enabled boolean not null default false,
  sort_order integer not null default 0,
  updated_by uuid,
  created_date timestamptz not null default now(),
  updated_date timestamptz not null default now(),
  constraint topup_rates_limits_chk check (max_amount >= min_amount and fee < min_amount),
  constraint topup_rates_enabled_needs_rate check (not enabled or rate_per_usd is not null)
);
alter table public.topup_rates enable row level security;
revoke all on public.topup_rates from anon, authenticated;
grant select on public.topup_rates to anon, authenticated;
grant all on public.topup_rates to service_role;
drop policy if exists "topup_rates public read" on public.topup_rates;
create policy "topup_rates public read" on public.topup_rates for select using (true);

drop trigger if exists touch_topup_rates on public.topup_rates;
create trigger touch_topup_rates before update on public.topup_rates
  for each row execute function public.touch_updated_date();

do $$ begin
  alter publication supabase_realtime add table public.topup_rates;
exception when duplicate_object then null; end $$;

-- Pesos first. No rate yet: an admin sets it (and enables it) in Admin > Payments.
insert into public.topup_rates (currency, name, symbol, min_amount, max_amount, enabled, sort_order)
values ('PHP', 'Philippine peso', '₱', 500, 100000, false, 10)
on conflict (currency) do nothing;

/* 3. Append-only history of every rate / fee / limit change ------------------------- */
create table if not exists public.topup_rate_history (
  id uuid primary key default gen_random_uuid(),
  currency text not null,
  rate_per_usd numeric(18,6),
  previous_rate numeric(18,6),
  fee numeric(14,2) not null,
  min_amount numeric(14,2) not null,
  max_amount numeric(14,2) not null,
  enabled boolean not null,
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

create or replace function public.log_topup_rate_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if tg_op = 'UPDATE' and (new.rate_per_usd, new.fee, new.min_amount, new.max_amount, new.enabled)
     is not distinct from (old.rate_per_usd, old.fee, old.min_amount, old.max_amount, old.enabled) then
    return null;
  end if;
  select coalesce(p.full_name, p.email) into v_name from public.profiles p where p.id = new.updated_by;
  insert into public.topup_rate_history
    (currency, rate_per_usd, previous_rate, fee, min_amount, max_amount, enabled, changed_by, changed_by_name)
  values
    (new.currency, new.rate_per_usd, case when tg_op = 'UPDATE' then old.rate_per_usd end, new.fee,
     new.min_amount, new.max_amount, new.enabled, new.updated_by, v_name);
  return null;
end; $$;
revoke all on function public.log_topup_rate_change() from public, anon, authenticated;

drop trigger if exists log_topup_rate_change on public.topup_rates;
create trigger log_topup_rate_change after insert or update on public.topup_rates
  for each row execute function public.log_topup_rate_change();

/* 4. Payment methods belong to a currency --------------------------------------------- */
-- Manual methods (GCash, bank transfer…) take that currency. A live card
-- gateway with no currency charges USD directly.
alter table public.payment_methods
  add column if not exists currency text references public.topup_rates(currency) on update cascade;
update public.payment_methods set currency = 'PHP' where currency is null and type <> 'live_gateway';

/* 5. Ledger: currency + the paid side of each top-up ---------------------------------- */
alter table public.wallet_transactions
  add column if not exists currency text not null default 'USD',
  add column if not exists paid_amount numeric(14,2),
  add column if not exists paid_currency text,
  add column if not exists fx_rate numeric(18,6),
  add column if not exists fee_amount numeric(14,2),
  -- Short, human-readable reference for receipts, emails and support.
  add column if not exists reference_code text
    default ('BK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)));

update public.wallet_transactions
   set reference_code = 'BK-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10))
 where reference_code is null;

create unique index if not exists wallet_transactions_reference_code_uniq
  on public.wallet_transactions (reference_code);

/* 6. Ledger is append-only ------------------------------------------------------------ */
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

/* 7. Capability: who may change rates ------------------------------------------------- */
insert into public.admin_capabilities (key, label, category, min_level, sort_order) values
  ('fx.manage', 'Set top-up currencies and rates', 'finance', 80, 135)
on conflict (key) do update
  set label = excluded.label, category = excluded.category,
      min_level = excluded.min_level, sort_order = excluded.sort_order;

insert into public.role_capabilities (role_id, capability_key, allowed)
select r.id, 'fx.manage', true
  from public.roles r
 where r.is_system = true and r.level >= 80
on conflict (role_id, capability_key) do nothing;
