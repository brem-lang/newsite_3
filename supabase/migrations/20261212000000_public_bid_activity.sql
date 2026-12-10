-- Home "Live bids" feed: every number is public in Open Numbers.
--
-- The product owner confirmed that all players' numbers are visible on purpose
-- (bidkita-test-report01.md, design note), and the auction page already shows
-- the full round log. The feed still masked other players' Open Numbers
-- amounts as "Sealed", which contradicted that. It now returns every amount,
-- plus whether the number was cancelled (a duplicate), and still never says
-- who placed someone else's bid.
--
-- The return type changes (new burned column), so the function is dropped
-- and recreated.

drop function if exists public.recent_bid_activity(uuid[], integer);

create function public.recent_bid_activity(_auction_ids uuid[], _limit integer default 20)
returns table (id uuid, auction_id uuid, created_date timestamptz, is_mine boolean, amount numeric, burned boolean)
language sql
stable
security definer
set search_path to 'public'
as $$
  select
    b.id,
    b.auction_id,
    b.created_date,
    (b.user_id = auth.uid()) as is_mine,
    b.amount,
    coalesce(b.burned, false) as burned
  from public.bids b
  join public.auctions a on a.id = b.auction_id
  where auth.uid() is not null
    and b.auction_id = any(coalesce(_auction_ids, '{}'::uuid[]))
    and not b.archived
    and a.status = 'live'
    and not a.is_test
  order by b.created_date desc
  limit least(greatest(coalesce(_limit, 20), 1), 50);
$$;

revoke all on function public.recent_bid_activity(uuid[], integer) from public, anon;
grant execute on function public.recent_bid_activity(uuid[], integer) to authenticated, service_role;
