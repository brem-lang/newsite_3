-- Strict scheduled start.
--
-- An auction with scheduled_start_time now goes live only at that time.
-- Members can still join early (they pay the entry fee and take a seat), but
-- the clock does not start on the first join. The auction-tick cron (edge
-- function ensureAuctionState) starts it once the schedule passes.
-- Auctions without a schedule keep starting on the first join.
--
-- Body is otherwise unchanged from 20261205000000_wallet_user_lock.sql, so run
-- this AFTER that migration.

CREATE OR REPLACE FUNCTION public.join_auction_atomic(_auction_id uuid, _user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a public.auctions;
  bal numeric;
  new_status text;
  new_start timestamptz;
  new_end timestamptz;
begin
  select * into a from public.auctions where id = _auction_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;

  if a.status = 'ended' then
    return jsonb_build_object('ok', false, 'error', 'Auction ended');
  end if;

  if _user_id::text = any(a.subscriber_ids) then
    return jsonb_build_object('ok', false, 'error', 'already_joined');
  end if;

  -- Same key as buy_bid_credits: one wallet charge per user at a time.
  perform pg_advisory_xact_lock(hashtextextended(_user_id::text, 0));

  select public.available_balance(_user_id) into bal;

  if bal < a.entry_fee then
    return jsonb_build_object('ok', false, 'error', 'insufficient_balance');
  end if;

  insert into public.wallet_transactions (user_id, type, amount, description, auction_id, status)
  values (_user_id, 'subscription', -abs(a.entry_fee), 'Entry fee: ' || a.title, a.id, 'confirmed');

  new_status := a.status;
  new_start := a.start_time;
  new_end := a.end_time;
  -- Scheduled auctions wait for their time; the tick starts them.
  if a.status = 'open' and a.start_time is null
     and (a.scheduled_start_time is null or now() >= a.scheduled_start_time) then
    new_status := 'live';
    new_start := now();
    new_end := now() + make_interval(mins => a.duration_minutes);
  end if;

  update public.auctions
  set subscriber_ids = array_append(subscriber_ids, _user_id::text),
      status = new_status,
      start_time = new_start,
      end_time = new_end
  where id = a.id;

  return jsonb_build_object('ok', true, 'status', new_status);
end;
$function$;
