-- Telegram alerts for top-ups (TELEGRAM-TOPUP-ALERTS-PLAN.md).
-- The bot token and channel id live only in the functions service env, never here.

/* 1. Alerts that could not be sent, retried by the auction tick. No policies: only the
      service role reads or writes it. transaction_id lets a retry re-check for test data. */
create table if not exists public.telegram_outbox (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null,
  text text not null,
  attempts int not null default 0,
  next_try_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists telegram_outbox_next_try_idx on public.telegram_outbox (next_try_at);
alter table public.telegram_outbox enable row level security;
revoke all on public.telegram_outbox from public, anon, authenticated;
grant select, insert, update, delete on public.telegram_outbox to service_role;

/* 2. Last successful send, shown in Admin -> System. One row. */
create table if not exists public.telegram_state (
  id int primary key default 1 check (id = 1),
  last_sent_at timestamptz
);
insert into public.telegram_state (id) values (1) on conflict (id) do nothing;
alter table public.telegram_state enable row level security;
revoke all on public.telegram_state from public, anon, authenticated;
grant select, insert, update on public.telegram_state to service_role;

/* 3. On/off switches, changed by staff with system.manage (existing site_settings policies). */
alter table public.site_settings
  add column if not exists tg_alert_new_topup boolean not null default true,
  add column if not exists tg_alert_decision boolean not null default true,
  add column if not exists tg_alert_duplicates boolean not null default true;

/* 4. Other top-ups with the same screenshot or the same reference (exact, ignoring case).
      Shared by the review dialog and the alerts. */
create or replace function public.topup_duplicates(_txn_id uuid)
returns table (kind text, id uuid, user_id uuid, reference_code text, status text,
               created_date timestamptz, member_name text)
language sql stable security definer set search_path = public as $$
  with t as (
    select x.id, x.is_test, x.proof_sha256, lower(btrim(x.reference)) as ref
      from public.wallet_transactions x
     where x.id = _txn_id and x.type = 'topup'
  )
  (select 'image', w.id, w.user_id, w.reference_code, w.status, w.created_date,
          coalesce(nullif(btrim(p.full_name), ''), p.email)
     from t
     join public.wallet_transactions w
       on w.proof_sha256 = t.proof_sha256 and w.id <> t.id and w.is_test = t.is_test
     left join public.profiles p on p.id = w.user_id
    order by w.created_date desc
    limit 5)
  union all
  (select 'reference', w.id, w.user_id, w.reference_code, w.status, w.created_date,
          coalesce(nullif(btrim(p.full_name), ''), p.email)
     from t
     join public.wallet_transactions w
       on lower(w.reference) = t.ref and w.type = 'topup' and coalesce(w.reference, '') <> ''
      and w.id <> t.id and w.is_test = t.is_test
     left join public.profiles p on p.id = w.user_id
    order by w.created_date desc
    limit 5);
$$;
revoke all on function public.topup_duplicates(uuid) from public, anon, authenticated;
grant execute on function public.topup_duplicates(uuid) to service_role;
