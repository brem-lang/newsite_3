-- Safety net: a user's own spending can never take their wallet below ₱0.
--
-- 20261205000000_wallet_user_lock.sql serializes the balance check per user in
-- join_auction_atomic, place_ascending_bid, place_closest_bid and
-- buy_bid_credits. This trigger re-checks the result after the charge is
-- written, so any future code path that charges without the lock fails
-- instead of overdrawing.
--
-- Scope: only self-service spending (entry fees, bid fees, extra bids).
-- Admin adjustments, refunds and winner charges are deliberately not covered:
-- staff may need to correct a balance, and the scheduled auction settlement
-- must never be blocked by this check.
--
-- On failure the whole calling transaction rolls back (the bid / seat /
-- credits are not created either).

create or replace function public.wallet_no_overdraw()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  bal numeric;
begin
  -- Same figure as available_balance(), without its clamp at 0.
  select coalesce(round(sum(amount)::numeric, 2), 0) - public.held_amount(new.user_id)
    into bal
  from public.wallet_transactions
  where user_id = new.user_id and status not in ('pending', 'failed');

  if bal < 0 then
    raise exception 'insufficient_balance: wallet would go below 0 (% after %)', bal, new.type
      using errcode = 'check_violation';
  end if;
  return null;
end;
$function$;

revoke all on function public.wallet_no_overdraw() from public, anon, authenticated;

drop trigger if exists wallet_no_overdraw on public.wallet_transactions;
create trigger wallet_no_overdraw
  after insert on public.wallet_transactions
  for each row
  when (new.amount < 0
        and new.type in ('subscription', 'bid_fee', 'bid_credits')
        and new.status not in ('pending', 'failed'))
  execute function public.wallet_no_overdraw();
