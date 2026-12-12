-- Closest to Price (2026-12-13, CLOSEST-TO-PRICE-PLAN.md).
--
--   1. The winner of a "closest" round is the HIGHEST unique (never cancelled)
--      number below the selling price, not the lowest. Example: selling price
--      $1,000 -> numbers $0.01 .. $999.99; if $999.99 is cancelled, $999.98 is
--      checked next, and so on. Still no winner (full refund) when every number
--      is cancelled.
--   2. The winner pays the selling price (target_price), not their number. That
--      is done in the api edge function; nothing here charges anyone.
--   3. New auctions.market_price: the normal shop price shown next to the
--      selling price ("Market price $1,199 · Win it for $1,000"). Display only.
--
-- Picking, cancelling, fees, limits and refunds are unchanged.
-- Run after 20261215010000_auction_image_types.sql.

/* 1. Winner: highest unique number below the price ------------------------------------ */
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
  order by b.amount desc, b.created_date asc
  limit 1;
$$;

revoke all on function public.open_numbers_winner(uuid) from public, anon, authenticated;
grant execute on function public.open_numbers_winner(uuid) to service_role;

/* 3. Market price --------------------------------------------------------------------- */
alter table public.auctions add column if not exists market_price numeric;
alter table public.auctions drop constraint if exists auctions_market_price_nonneg;
alter table public.auctions add constraint auctions_market_price_nonneg
  check (market_price is null or market_price >= 0) not valid;
