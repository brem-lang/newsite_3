-- Open Numbers ("closest" mode): final rules, 2026-12-09.
--
--   1. Free numbers cost nothing. After the free quota is used, each extra
--      number is charged extra_bid_price at the moment it is submitted, up to
--      max_extra_numbers per player. There is no pre-bought credits step any more.
--   2. No lockstep: players submit independently, nobody waits for anybody.
--   3. Range is $0.01 .. target - $0.01 in whole cents; the target itself is refused.
--   4. A round with no unique number, or a cancelled auction, refunds every
--      fee of that round (entry, extra numbers, numbers cancelled as duplicates).
--   5. The LOWEST unique number wins. Duplicates never win.
--   + The free-pool timer compression is gone: a round runs to its end time.
--   + Anti-collusion: the IP of every join / number is logged, and accounts that
--     share an IP inside one auction are flagged for admin review.
--
-- Run after 20261209000000_strict_scheduled_start.sql.

/* 1. Settings ----------------------------------------------------------------------- */
alter table public.auctions
  add column if not exists max_extra_numbers integer not null default 0;

-- Existing Open Numbers auctions that have not finished: no per-number fee, a
-- real free quota (unlimited is no longer offered) and an extra cap matching the
-- free quota when extras were on sale.
update public.auctions
   set bid_fee = 0,
       bids_per_participant = case when coalesce(bids_per_participant, 0) <= 0 then 10 else bids_per_participant end,
       max_extra_numbers = case
         when coalesce(extra_bid_price, 0) > 0 and max_extra_numbers = 0
           then greatest(coalesce(nullif(bids_per_participant, 0), 10), 1)
         else max_extra_numbers end
 where mode = 'closest'
   and status in ('open', 'live');

-- max_extra_numbers is frozen while live, like the other fee fields
-- (guard_auction_writes covers those; this keeps that function untouched).
create or replace function public.guard_open_numbers_live()
returns trigger
language plpgsql
as $$
declare
  claims text := nullif(current_setting('request.jwt.claims', true), '');
  caller text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    case when claims is null then null else claims::jsonb ->> 'role' end
  );
begin
  if caller is null or caller not in ('anon', 'authenticated') then
    return new;
  end if;
  if old.status = 'live' and new.max_extra_numbers is distinct from old.max_extra_numbers then
    raise exception 'Fees and number limits cannot change while the auction is live.';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_open_numbers_live on public.auctions;
create trigger guard_open_numbers_live before update on public.auctions
  for each row execute function public.guard_open_numbers_live();

/* 2. What each number cost ------------------------------------------------------------ */
alter table public.bids
  add column if not exists fee_charged numeric(12,2) not null default 0;

/* 3. Ledger rows carry the round they belong to ------------------------------------- */
-- A relaunch reuses the auction row with round + 1, so refunds must be scoped
-- to one round. Rows written before this migration keep auction_round = null
-- and are treated as round 1.
alter table public.wallet_transactions
  add column if not exists auction_round integer;

create or replace function public.stamp_wallet_auction_round()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.auction_id is not null and new.auction_round is null then
    select coalesce(round, 1) into new.auction_round from public.auctions where id = new.auction_id;
  end if;
  return new;
end;
$$;

drop trigger if exists stamp_wallet_auction_round on public.wallet_transactions;
create trigger stamp_wallet_auction_round before insert on public.wallet_transactions
  for each row execute function public.stamp_wallet_auction_round();

create index if not exists wallet_transactions_auction_round_idx
  on public.wallet_transactions (auction_id, auction_round, user_id);

/* 4. Submit a number ------------------------------------------------------------------ */
create or replace function public.place_closest_bid(_auction_id uuid, _user_id uuid, _amount numeric, _client_request_id text default null::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  a public.auctions;
  rnd integer;
  existing public.bids;
  dup public.bids;
  new_bid uuid;
  cents bigint;
  target_cents bigint;
  amt numeric(12,2);
  free_quota integer;
  prepaid integer;
  extra_max integer;
  extra_price numeric(12,2);
  total_cap integer;
  used integer;
  fee numeric(12,2) := 0;
  bal numeric;
  rate_lim integer;
  rate_win integer;
  rate_used integer;
  win_start timestamptz;
  retry_after integer;
  did_burn boolean := false;
begin
  if _client_request_id is not null then
    select * into dup from public.bids
    where auction_id = _auction_id and user_id = _user_id and client_request_id = _client_request_id
    limit 1;
    if found then
      return jsonb_build_object('ok', true, 'duplicate', true, 'burned', dup.burned, 'fee', dup.fee_charged);
    end if;
  end if;

  -- One row lock per auction: every submit in this auction is serialised, so
  -- quota counts and duplicate detection can never race.
  select * into a from public.auctions where id = _auction_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if a.status <> 'live' or a.end_time is null or now() >= a.end_time then
    return jsonb_build_object('ok', false, 'error', 'Auction ended');
  end if;
  if not (_user_id::text = any(a.subscriber_ids)) then
    return jsonb_build_object('ok', false, 'error', 'not_subscribed');
  end if;

  rnd := coalesce(a.round, 1);
  target_cents := round(coalesce(a.target_price, 0) * 100)::bigint;
  if target_cents < 2 then
    return jsonb_build_object('ok', false, 'error', 'no_target_price');
  end if;

  -- Whole cents only, from $0.01 up to one cent below the selling price.
  if _amount is null then
    return jsonb_build_object('ok', false, 'error', 'out_of_range', 'max', (target_cents - 1) / 100.0);
  end if;
  cents := round(_amount * 100)::bigint;
  if abs(_amount * 100 - cents) > 0.000001 then
    return jsonb_build_object('ok', false, 'error', 'bad_step');
  end if;
  if cents < 1 or cents >= target_cents then
    return jsonb_build_object('ok', false, 'error', 'out_of_range', 'max', (target_cents - 1) / 100.0);
  end if;
  amt := cents / 100.0;

  free_quota := greatest(coalesce(a.bids_per_participant, 0), 1);
  extra_price := greatest(coalesce(a.extra_bid_price, 0), 0);
  extra_max := case when extra_price > 0 then greatest(coalesce(a.max_extra_numbers, 0), 0) else 0 end;
  -- Credits bought under the old pre-pay flow stay usable (already paid for).
  select coalesce(sum(credits), 0) into prepaid
  from public.bid_credits
  where auction_id = _auction_id and user_id = _user_id and round = rnd;
  prepaid := coalesce(prepaid, 0);
  total_cap := free_quota + greatest(extra_max, prepaid);

  -- Cancelled (duplicate) numbers count toward the quota.
  select count(*) into used
  from public.bids
  where auction_id = _auction_id and round = rnd and archived = false and user_id = _user_id;

  if used >= total_cap then
    return jsonb_build_object('ok', false, 'error', 'quota_reached',
      'quota', total_cap, 'used', used, 'free_quota', free_quota,
      'extra_max', extra_max, 'extra_price', extra_price);
  end if;

  if used >= free_quota + prepaid then
    fee := extra_price;
  end if;

  rate_lim := coalesce(a.bid_rate_limit, 0);
  rate_win := greatest(coalesce(a.bid_rate_window_minutes, 10), 1);
  if rate_lim > 0 then
    win_start := public.bid_window_start(rate_win);
    select count(*) into rate_used
    from public.bids
    where auction_id = _auction_id and user_id = _user_id and archived = false and created_date >= win_start;
    if coalesce(rate_used, 0) >= rate_lim then
      retry_after := greatest(ceil(extract(epoch from (win_start + make_interval(mins => rate_win) - now())))::int, 1);
      return jsonb_build_object('ok', false, 'error', 'rate_limited',
        'limit', rate_lim, 'window_minutes', rate_win, 'retry_after', retry_after);
    end if;
  end if;

  if fee > 0 then
    -- Same key as every other wallet charge: one charge per user at a time.
    perform pg_advisory_xact_lock(hashtextextended(_user_id::text, 0));
    select public.available_balance(_user_id) into bal;
    if bal < fee then
      return jsonb_build_object('ok', false, 'error', 'insufficient_funds_for_fee', 'balance', bal, 'fee', fee);
    end if;
  end if;

  select * into existing
  from public.bids
  where auction_id = _auction_id and round = rnd and archived = false and amount = amt
  order by burned desc, created_date asc
  limit 1;

  if found then
    if existing.burned then
      -- Already cancelled: refused, not charged, does not use a number.
      return jsonb_build_object('ok', false, 'error', 'number_burned');
    end if;
    if existing.user_id = _user_id then
      return jsonb_build_object('ok', false, 'error', 'duplicate_own');
    end if;
    update public.bids set burned = true, burned_at = now() where id = existing.id;
    insert into public.bids (auction_id, user_id, amount, round, burned, burned_at, client_request_id, fee_charged)
    values (_auction_id, _user_id, amt, rnd, true, now(), _client_request_id, fee)
    returning id into new_bid;
    did_burn := true;
  else
    insert into public.bids (auction_id, user_id, amount, round, client_request_id, fee_charged)
    values (_auction_id, _user_id, amt, rnd, _client_request_id, fee)
    returning id into new_bid;
  end if;

  if fee > 0 then
    insert into public.wallet_transactions (user_id, type, amount, description, notes, auction_id, auction_round, status)
    values (_user_id, 'bid_credits', -abs(fee),
      'Extra number ' || to_char(amt, 'FM999999990.00') || ': ' || a.title,
      'bid:' || new_bid::text, a.id, rnd, 'confirmed');
  end if;

  return jsonb_build_object(
    'ok', true, 'burned', did_burn, 'fee', fee, 'amount', amt,
    'burned_user_id', case when did_burn then existing.user_id else null end,
    'used', used + 1, 'quota', total_cap, 'free_quota', free_quota,
    'extra_max', extra_max, 'extra_price', extra_price,
    'end_time', a.end_time
  );
end;
$function$;

revoke all on function public.place_closest_bid(uuid, uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.place_closest_bid(uuid, uuid, numeric, text) to service_role;

-- Extras are paid per submitted number now; the old bulk purchase is retired.
create or replace function public.buy_bid_credits(_auction_id uuid, _user_id uuid, _count integer)
 returns jsonb
 language sql
 security definer
 set search_path to 'public'
as $function$
  select jsonb_build_object('ok', false, 'error', 'extra_numbers_pay_per_submit');
$function$;

/* 5. Winner and active players ------------------------------------------------------- */
-- Lowest unique (never cancelled) number of the current round, below the price.
create or replace function public.open_numbers_winner(_auction_id uuid)
returns table (user_id uuid, amount numeric)
language sql
stable
security definer
set search_path = public
as $$
  select b.user_id, b.amount
  from public.bids b
  join public.auctions a on a.id = b.auction_id
  where b.auction_id = _auction_id
    and b.round = coalesce(a.round, 1)
    and b.archived = false
    and b.burned = false
    and b.amount > 0
    and b.amount < coalesce(a.target_price, 0)
  order by b.amount asc, b.created_date asc
  limit 1;
$$;

-- Players with at least one valid (not cancelled) number in the current round.
create or replace function public.open_numbers_active_count(_auction_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(distinct b.user_id)::int
  from public.bids b
  join public.auctions a on a.id = b.auction_id
  where b.auction_id = _auction_id
    and b.round = coalesce(a.round, 1)
    and b.archived = false
    and b.burned = false;
$$;

revoke all on function public.open_numbers_winner(uuid) from public, anon, authenticated;
revoke all on function public.open_numbers_active_count(uuid) from public, anon, authenticated;
grant execute on function public.open_numbers_winner(uuid) to service_role;
grant execute on function public.open_numbers_active_count(uuid) to service_role;

/* 6. Full refund of one round -------------------------------------------------------- */
-- Refunds, per user, everything paid into the current round (entry fee, per-number
-- fees, extra numbers including cancelled ones) minus what was already refunded
-- for that round. Safe to call any number of times: a second call pays nothing.
create or replace function public.refund_auction_round(_auction_id uuid, _reason text default 'round_voided')
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  a public.auctions;
  rnd integer;
  r record;
  refunded numeric := 0;
  cnt integer := 0;
begin
  select * into a from public.auctions where id = _auction_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  rnd := coalesce(a.round, 1);

  for r in
    select wt.user_id,
           round(coalesce(sum(case when wt.type in ('subscription', 'bid_fee', 'bid_credits') then -wt.amount end), 0)::numeric, 2) as spent,
           round(coalesce(sum(case when wt.type = 'refund' then wt.amount end), 0)::numeric, 2) as back
    from public.wallet_transactions wt
    where wt.auction_id = _auction_id
      and coalesce(wt.auction_round, 1) = rnd
      and wt.status not in ('pending', 'failed', 'cancelled')
      and wt.type in ('subscription', 'bid_fee', 'bid_credits', 'refund')
    group by wt.user_id
  loop
    if r.spent - r.back < 0.01 then
      continue;
    end if;
    perform pg_advisory_xact_lock(hashtextextended(r.user_id::text, 0));
    insert into public.wallet_transactions (user_id, type, amount, description, notes, auction_id, auction_round, status)
    values (r.user_id, 'refund', r.spent - r.back,
      'Refund (' || _reason || '): ' || a.title,
      'round:' || rnd || ' reason:' || _reason, _auction_id, rnd, 'confirmed');
    refunded := refunded + (r.spent - r.back);
    cnt := cnt + 1;
  end loop;

  return jsonb_build_object('ok', true, 'refunded', refunded, 'users', cnt, 'round', rnd, 'reason', _reason);
end;
$function$;

-- Cancel = full refund of the round + void the auction.
create or replace function public.void_auction_refund(_auction_id uuid, _reason text default 'round_voided')
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  res jsonb;
begin
  res := public.refund_auction_round(_auction_id, _reason);
  if not coalesce((res ->> 'ok')::boolean, false) then
    return res;
  end if;

  update public.auctions
  set status = 'voided',
      winner_id = null,
      winner_name = null,
      highest_bidder_id = null,
      paid = false
  where id = _auction_id;

  update public.bids set archived = true
  where auction_id = _auction_id and archived = false;

  return res;
end;
$function$;

revoke all on function public.refund_auction_round(uuid, text) from public, anon, authenticated;
revoke all on function public.void_auction_refund(uuid, text) from public, anon, authenticated;
grant execute on function public.refund_auction_round(uuid, text) to service_role;
grant execute on function public.void_auction_refund(uuid, text) to service_role;

/* 7. Anti-collusion: IP log ---------------------------------------------------------- */
create table if not exists public.auction_ip_log (
  id bigserial primary key,
  auction_id uuid not null references public.auctions(id) on delete cascade,
  round integer not null default 1,
  user_id uuid not null,
  ip text not null,
  action text not null,              -- 'join' | 'bid'
  user_agent text,
  created_date timestamptz not null default now()
);

create index if not exists auction_ip_log_auction_ip_idx on public.auction_ip_log (auction_id, round, ip);
create index if not exists auction_ip_log_user_idx on public.auction_ip_log (user_id, created_date desc);

alter table public.auction_ip_log enable row level security;
-- No policies: only the service role (edge function) reads or writes it.
revoke all on public.auction_ip_log from anon, authenticated;
grant all on public.auction_ip_log to service_role;
grant usage, select on sequence public.auction_ip_log_id_seq to service_role;

-- IPs used by more than one account inside one auction round.
create or replace function public.auction_shared_ips(_auction_id uuid, _round integer default null)
returns table (ip text, user_ids uuid[], accounts integer, events integer, last_seen timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select l.ip,
         array_agg(distinct l.user_id) as user_ids,
         count(distinct l.user_id)::int as accounts,
         count(*)::int as events,
         max(l.created_date) as last_seen
  from public.auction_ip_log l
  join public.auctions a on a.id = l.auction_id
  where l.auction_id = _auction_id
    and l.round = coalesce(_round, coalesce(a.round, 1))
  group by l.ip
  having count(distinct l.user_id) > 1
  order by count(distinct l.user_id) desc, max(l.created_date) desc;
$$;

revoke all on function public.auction_shared_ips(uuid, integer) from public, anon, authenticated;
grant execute on function public.auction_shared_ips(uuid, integer) to service_role;
