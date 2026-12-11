-- Test report 03 (2026-12-11), phase 1 fixes.
--
--   1. Issue 4: entry fees and number fees are never refundable for a round
--      that ended with a winner (terms, section 4). refund_wallet_charge now
--      refuses them with 'auction_has_winner', both when a member files a
--      request (dry run) and when an admin approves one.
--   2. Issue 2: activity log rows written from the browser always carry the
--      signed-in user as the actor. The client used to send the customer
--      session's name even for actions done in /admin. The action itself
--      always ran with the staff session; only the recorded name was wrong.
--      Rows written before this migration keep their old (possibly wrong) actor.
--
-- Run after 20261213000000_participation_limits.sql.

/* 1. No refund of auction fees once the round has a winner -------------------------- */
create or replace function public.refund_wallet_charge(_txn_id uuid, _dry_run boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  t public.wallet_transactions;
  a public.auctions;
  has_auction boolean := false;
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
    has_auction := found;
    if has_auction and a.status = 'live' then
      return jsonb_build_object('ok', false, 'error', 'auction_live');
    end if;

    if t.type in ('subscription', 'bid_fee', 'bid_credits') then
      rnd := coalesce(t.auction_round, 1);

      -- A round with a valid winner keeps every fee, including fees for
      -- numbers cancelled as duplicates. Checked from the round history and,
      -- for the current round, from the auction row itself.
      if exists (
           select 1 from public.auction_rounds r
           where r.auction_id = t.auction_id and r.round = rnd and r.outcome = 'won'
         )
         or (has_auction
             and coalesce(a.round, 1) = rnd
             and a.winner_id is not null
             and a.status in ('ended', 'archived')) then
        return jsonb_build_object('ok', false, 'error', 'auction_has_winner');
      end if;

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

/* 2. The activity log actor comes from the session, never from the client ------------ */
create or replace function public.stamp_activity_actor()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  p public.profiles;
begin
  -- Server code (service role) records the actor it acted for; keep it.
  if not public.is_browser_caller() then
    return new;
  end if;
  new.actor_id := auth.uid();
  select * into p from public.profiles where id = auth.uid();
  new.actor_name := coalesce(
    nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''),
    nullif(p.full_name, ''),
    nullif(p.email, ''),
    'unknown'
  );
  return new;
end;
$$;

drop trigger if exists stamp_activity_actor on public.activity_logs;
create trigger stamp_activity_actor before insert on public.activity_logs
  for each row execute function public.stamp_activity_actor();
