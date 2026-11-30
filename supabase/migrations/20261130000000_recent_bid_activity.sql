-- Home "Live bids" feed for every live auction, sealed ones included.
--
-- Members may not read other participants' numbers in a live sealed
-- ("closest") round (see the "bids read authenticated" policy), so the feed
-- reads through this function instead of the table. It returns when a bid was
-- placed and on which auction, never who placed it; the amount is only
-- included for the caller's own bids and for auctions whose bids are public.

create or replace function public.recent_bid_activity(_auction_ids uuid[], _limit integer default 20)
returns table (id uuid, auction_id uuid, created_date timestamptz, is_mine boolean, amount numeric)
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
    case
      when b.user_id = auth.uid() or coalesce(a.mode, 'ascending') <> 'closest' then b.amount
    end as amount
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
