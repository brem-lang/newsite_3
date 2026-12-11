-- Fair participation limits, 2026-12-11.
--
-- Stops one player from taking a large share of an auction's numbers in a short
-- time. A "submission" is one bid row: free or paid, unique, duplicated or
-- cancelled, every row counts. Adding wallet funds or buying extras never
-- raises or resets a limit, because the limits count rows, not money.
--
-- Per auction (super admin only):
--   max_submissions_per_user     0 = off. Cap per player for the current round.
--   max_submissions_per_request  numbers accepted in one request (default 1).
--   submission_cooldown_seconds  0 = off. Wait between a player's requests.
-- Platform wide (super admin only, site_settings key 'global'):
--   daily_submission_limit       0 = off. Cap per player per calendar day, all
--                                auctions together, in the site timezone.
--
-- Checks run before any number is recorded or any fee is charged. The existing
-- free / extra number quota (place_closest_bid) is unchanged and still applies.
--
-- Run after 20261212000000_public_bid_activity.sql. Deploy order: this
-- migration -> edge function -> front end.

/* 1. Settings ---------------------------------------------------------------------- */
alter table public.auctions
  add column if not exists max_submissions_per_user integer not null default 0,
  add column if not exists max_submissions_per_request integer not null default 1,
  add column if not exists submission_cooldown_seconds integer not null default 0;

alter table public.site_settings
  add column if not exists daily_submission_limit integer not null default 0;

-- Daily counts scan a player's own rows across every auction.
create index if not exists bids_user_created_idx on public.bids (user_id, created_date);

/* 2. Only a super admin changes the limits ----------------------------------------- */
create or replace function public.caller_is_super()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select is_super from public.profiles where id = auth.uid()), false);
$$;

create or replace function public.guard_participation_limits()
returns trigger
language plpgsql
as $$
begin
  -- Server code (service role) is trusted; browser writes need a super admin.
  if not public.is_browser_caller() or public.caller_is_super() then
    return new;
  end if;
  if tg_table_name = 'auctions' then
    if (tg_op = 'INSERT' and (new.max_submissions_per_user <> 0
                              or new.max_submissions_per_request <> 1
                              or new.submission_cooldown_seconds <> 0))
       or (tg_op = 'UPDATE' and (new.max_submissions_per_user is distinct from old.max_submissions_per_user
                                 or new.max_submissions_per_request is distinct from old.max_submissions_per_request
                                 or new.submission_cooldown_seconds is distinct from old.submission_cooldown_seconds)) then
      raise exception 'Only a super admin can change participation limits.';
    end if;
  else
    if (tg_op = 'INSERT' and new.daily_submission_limit <> 0)
       or (tg_op = 'UPDATE' and new.daily_submission_limit is distinct from old.daily_submission_limit) then
      raise exception 'Only a super admin can change participation limits.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_participation_limits on public.auctions;
create trigger guard_participation_limits before insert or update on public.auctions
  for each row execute function public.guard_participation_limits();
drop trigger if exists guard_participation_limits on public.site_settings;
create trigger guard_participation_limits before insert or update on public.site_settings
  for each row execute function public.guard_participation_limits();

alter table public.auctions
  drop constraint if exists auctions_participation_limits_check;
alter table public.auctions
  add constraint auctions_participation_limits_check check (
    max_submissions_per_user >= 0
    and max_submissions_per_request between 1 and 50
    and submission_cooldown_seconds between 0 and 86400
  );
alter table public.site_settings
  drop constraint if exists site_settings_daily_submission_limit_check;
alter table public.site_settings
  add constraint site_settings_daily_submission_limit_check check (daily_submission_limit >= 0);

/* 3. Where a player stands --------------------------------------------------------- */
-- Read-only snapshot used by the checks below and by the bid panel.
create or replace function public.participation_status(_auction_id uuid, _user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  a public.auctions;
  tz text;
  day_start timestamptz;
  day_end timestamptz;
  auction_used integer;
  daily_limit integer;
  daily_used integer;
  last_at timestamptz;
  cooldown integer;
  cooldown_left integer := 0;
begin
  select * into a from public.auctions where id = _auction_id;
  if not found then
    return null;
  end if;

  select coalesce(nullif(timezone, ''), 'UTC'), coalesce(daily_submission_limit, 0)
    into tz, daily_limit
  from public.site_settings
  order by (key = 'global') desc, created_date asc
  limit 1;
  tz := coalesce(tz, 'UTC');
  daily_limit := greatest(coalesce(daily_limit, 0), 0);
  begin
    day_start := date_trunc('day', now() at time zone tz) at time zone tz;
  exception when others then
    tz := 'UTC';
    day_start := date_trunc('day', now() at time zone 'UTC') at time zone 'UTC';
  end;
  day_end := (date_trunc('day', now() at time zone tz) + interval '1 day') at time zone tz;

  -- Every row of this round counts: free, paid, unique, duplicated, cancelled.
  select count(*) into auction_used
  from public.bids
  where auction_id = _auction_id and user_id = _user_id
    and round = coalesce(a.round, 1) and archived = false;

  -- Every row submitted today, in any auction or round.
  daily_used := 0;
  if daily_limit > 0 then
    select count(*) into daily_used
    from public.bids
    where user_id = _user_id and created_date >= day_start;
  end if;

  cooldown := greatest(coalesce(a.submission_cooldown_seconds, 0), 0);
  if cooldown > 0 then
    select max(created_date) into last_at
    from public.bids
    where auction_id = _auction_id and user_id = _user_id;
    if last_at is not null then
      cooldown_left := greatest(ceil(extract(epoch from (last_at + make_interval(secs => cooldown) - now())))::int, 0);
    end if;
  end if;

  return jsonb_build_object(
    'auction_cap', greatest(coalesce(a.max_submissions_per_user, 0), 0),
    'auction_used', auction_used,
    'auction_reached', coalesce(a.max_submissions_per_user, 0) > 0 and auction_used >= a.max_submissions_per_user,
    'daily_limit', daily_limit,
    'daily_used', daily_used,
    'daily_reached', daily_limit > 0 and daily_used >= daily_limit,
    'daily_resets_at', day_end,
    'per_request', greatest(coalesce(a.max_submissions_per_request, 1), 1),
    'cooldown_seconds', cooldown,
    'cooldown_left', cooldown_left
  );
end;
$$;

revoke all on function public.participation_status(uuid, uuid) from public, anon, authenticated;
grant execute on function public.participation_status(uuid, uuid) to service_role;

-- Null when _count more submissions are allowed, otherwise the refusal.
-- The caller must already hold the auction row lock and the player's advisory
-- lock, so two parallel requests can never both pass.
create or replace function public.participation_refusal(_auction_id uuid, _user_id uuid, _count integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  s jsonb := public.participation_status(_auction_id, _user_id);
begin
  if s is null then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if _count < 1 then
    return jsonb_build_object('ok', false, 'error', 'Invalid request');
  end if;
  if _count > (s ->> 'per_request')::int then
    return jsonb_build_object('ok', false, 'error', 'too_many_per_request', 'max', (s ->> 'per_request')::int);
  end if;
  -- The daily limit is checked first: when both are hit, "come back tomorrow"
  -- is the accurate message.
  if (s ->> 'daily_limit')::int > 0
     and (s ->> 'daily_used')::int + _count > (s ->> 'daily_limit')::int then
    return jsonb_build_object('ok', false, 'error', 'daily_limit_reached',
      'limit', (s ->> 'daily_limit')::int, 'used', (s ->> 'daily_used')::int,
      'resets_at', s ->> 'daily_resets_at');
  end if;
  if (s ->> 'auction_cap')::int > 0
     and (s ->> 'auction_used')::int + _count > (s ->> 'auction_cap')::int then
    return jsonb_build_object('ok', false, 'error', 'participation_limit_reached',
      'limit', (s ->> 'auction_cap')::int, 'used', (s ->> 'auction_used')::int);
  end if;
  if (s ->> 'cooldown_left')::int > 0 then
    return jsonb_build_object('ok', false, 'error', 'cooldown',
      'retry_after', (s ->> 'cooldown_left')::int, 'seconds', (s ->> 'cooldown_seconds')::int);
  end if;
  return null;
end;
$$;

revoke all on function public.participation_refusal(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.participation_refusal(uuid, uuid, integer) to service_role;

/* 4. Open Numbers: one or more numbers per request ----------------------------------- */
-- Wraps place_closest_bid, which keeps every existing rule (range, free/extra
-- quota, fees, duplicates). Number i of a request uses the idempotency key
-- "<key>" for the first and "<key>#i" for the rest, so a retried request is
-- recorded once.
create or replace function public.place_closest_bids(_auction_id uuid, _user_id uuid, _amounts numeric[], _client_request_id text default null::text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer := coalesce(array_length(_amounts, 1), 0);
  refusal jsonb;
  res jsonb;
  results jsonb := '[]'::jsonb;
  accepted integer := 0;
  i integer;
  key text;
begin
  if n = 0 then
    return jsonb_build_object('ok', false, 'error', 'Invalid request');
  end if;

  -- Same order as place_closest_bid (auction row, then the player's lock), so
  -- the two can never deadlock.
  perform 1 from public.auctions where id = _auction_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(_user_id::text, 0));

  -- A retried request is answered from what was recorded, never re-checked.
  if _client_request_id is null or not exists (
    select 1 from public.bids
    where auction_id = _auction_id and user_id = _user_id and client_request_id = _client_request_id
  ) then
    refusal := public.participation_refusal(_auction_id, _user_id, n);
    if refusal is not null then
      return refusal;
    end if;
  end if;

  for i in 1..n loop
    key := case when _client_request_id is null then null
                when i = 1 then _client_request_id
                else left(_client_request_id, 56) || '#' || i end;
    res := public.place_closest_bid(_auction_id, _user_id, _amounts[i], key);
    results := results || jsonb_build_array(res || jsonb_build_object('requested', _amounts[i]));
    if not coalesce((res ->> 'ok')::boolean, false) then
      exit;
    end if;
    accepted := accepted + 1;
  end loop;

  -- One number: the same answer place_closest_bid always gave.
  if n = 1 then
    return res;
  end if;
  return jsonb_build_object('ok', accepted > 0, 'batch', true, 'accepted', accepted,
    'requested', n, 'results', results,
    'error', case when accepted < n then res ->> 'error' else null end,
    'last', res);
end;
$$;

revoke all on function public.place_closest_bids(uuid, uuid, numeric[], text) from public, anon, authenticated;
grant execute on function public.place_closest_bids(uuid, uuid, numeric[], text) to service_role;

/* 5. Ascending: the same limits in front of place_ascending_bid ---------------------- */
create or replace function public.place_ascending_bid_limited(_auction_id uuid, _user_id uuid, _amount numeric, _client_request_id text default null::text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  refusal jsonb;
begin
  perform 1 from public.auctions where id = _auction_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(_user_id::text, 0));

  if _client_request_id is null or not exists (
    select 1 from public.bids
    where auction_id = _auction_id and user_id = _user_id and client_request_id = _client_request_id
  ) then
    refusal := public.participation_refusal(_auction_id, _user_id, 1);
    if refusal is not null then
      return refusal;
    end if;
  end if;

  return public.place_ascending_bid(_auction_id, _user_id, _amount, _client_request_id);
end;
$$;

revoke all on function public.place_ascending_bid_limited(uuid, uuid, numeric, text) from public, anon, authenticated;
grant execute on function public.place_ascending_bid_limited(uuid, uuid, numeric, text) to service_role;
