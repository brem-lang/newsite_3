-- Refund requests vs. the automatic Open Numbers refund.
--
-- A member's refund request on an auction charge (entry fee, number fee, extra
-- number) must never pay out money that the automatic round refund
-- (refund_auction_round) already returned, and vice versa. Both now work from
-- the same per-round balance: spent minus already refunded, for that user,
-- auction and round. Requests are also refused while the auction is live.
--
-- refund_wallet_charge(_txn_id, _dry_run):
--   _dry_run = true  -> only checks (used when the member files the request)
--   _dry_run = false -> pays the refund (used when an admin approves it)
-- Returns {ok, amount} or {ok:false, error}. Errors: not_found, not_confirmed,
-- auction_live, already_refunded, refund_amount_invalid.

create or replace function public.refund_wallet_charge(_txn_id uuid, _dry_run boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  t public.wallet_transactions;
  a public.auctions;
  rnd integer;
  spent numeric := 0;
  back numeric := 0;
  credit numeric;
  new_id uuid;
begin
  select * into t from public.wallet_transactions where id = _txn_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if t.status <> 'confirmed' then
    return jsonb_build_object('ok', false, 'error', 'not_confirmed');
  end if;

  credit := round(abs(coalesce(t.amount, 0))::numeric, 2);

  if t.auction_id is not null then
    -- Same lock the automatic refund takes, so the two can never interleave.
    select * into a from public.auctions where id = t.auction_id for update;
    if found and a.status = 'live' then
      return jsonb_build_object('ok', false, 'error', 'auction_live');
    end if;

    if t.type in ('subscription', 'bid_fee', 'bid_credits') then
      rnd := coalesce(t.auction_round, 1);
      select
        round(coalesce(sum(case when wt.type in ('subscription', 'bid_fee', 'bid_credits') then -wt.amount end), 0)::numeric, 2),
        round(coalesce(sum(case when wt.type = 'refund' then wt.amount end), 0)::numeric, 2)
      into spent, back
      from public.wallet_transactions wt
      where wt.auction_id = t.auction_id
        and wt.user_id = t.user_id
        and coalesce(wt.auction_round, 1) = rnd
        and wt.status not in ('pending', 'failed', 'cancelled')
        and wt.type in ('subscription', 'bid_fee', 'bid_credits', 'refund');
      -- Never more than what is still unrefunded in that round.
      credit := least(credit, spent - back);
      if credit < 0.01 then
        return jsonb_build_object('ok', false, 'error', 'already_refunded');
      end if;
    end if;
  end if;

  if credit < 0.01 then
    return jsonb_build_object('ok', false, 'error', 'refund_amount_invalid');
  end if;

  if _dry_run then
    return jsonb_build_object('ok', true, 'amount', credit);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(t.user_id::text, 0));
  begin
    insert into public.wallet_transactions
      (user_id, type, amount, description, auction_id, auction_round, status, provider_txn_id)
    values
      (t.user_id, 'refund', credit, 'Refund: ' || coalesce(t.description, ''),
       t.auction_id, t.auction_round, 'confirmed', 'refund:' || t.id)
    returning id into new_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'already_refunded');
  end;

  return jsonb_build_object('ok', true, 'amount', credit, 'refund_id', new_id);
end;
$function$;

revoke all on function public.refund_wallet_charge(uuid, boolean) from public, anon, authenticated;
grant execute on function public.refund_wallet_charge(uuid, boolean) to service_role;
