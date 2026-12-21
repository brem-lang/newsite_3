-- F-1, step 1 of 2: views for reading auctions. Run BEFORE the new front end.
--
-- Members and staff share one database role (authenticated), so a private
-- column can't be hidden from members on the table alone. The site reads:
--   auctions_public  signed out   (already exists, unchanged)
--   auctions_member  signed in    no costs or internal settings; other people's
--                                 ids are replaced (see below)
--   auctions_staff   /admin       every column, staff only
--
-- Changes nothing for the current site: the table stays readable until step 2
-- (20270102000000_auctions_hide_private_columns.sql). Safe to run again.
--
-- NEW COLUMN on auctions? Add it to these views. If members may see it, also
-- grant it: grant select (col) on public.auctions to authenticated;

begin;

-- What members see instead of other people's ids:
--   subscriber_ids     their own id if they joined, plus one blank per other
--                      seat, so the seat count still works
--   winner_id,         their own id, or 0000... for "someone else", so pages
--   highest_bidder_id  still know that there is a winner or a leader
drop view if exists public.auctions_member;
create view public.auctions_member with (security_barrier = true) as
select a.id, a.title, a.description, a.image_url, a.category_id, a.brand_id,
  a.entry_fee, a.max_subscribers, a.min_participants, a.start_price,
  a.current_price, a.bid_increment, a.target_price, a.market_price,
  a.duration_minutes, a.status, a.start_time, a.scheduled_start_time, a.end_time,
  a.featured, a.featured_order, a.round, a.mode, a.bid_fee,
  a.bids_per_participant, a.extra_bid_price, a.max_extra_numbers,
  a.bid_rate_limit, a.bid_rate_window_minutes, a.min_round_minutes,
  a.pool_warn_pct, a.restart_count, a.max_restarts, a.anti_snipe_seconds,
  a.winner_name, a.paid, a.is_test, a.created_date, a.updated_date,
  a.subscriber_count, a.void_reason, a.void_note, a.voided_at,
  case when me.id::text = any (a.subscriber_ids)
    then array[me.id::text] || array_fill(''::text, array[cardinality(a.subscriber_ids) - 1])
    else array_fill(''::text, array[cardinality(a.subscriber_ids)])
  end as subscriber_ids,
  case when a.winner_id is null or a.winner_id = me.id then a.winner_id
    else '00000000-0000-0000-0000-000000000000'::uuid end as winner_id,
  case when a.highest_bidder_id is null or a.highest_bidder_id = me.id then a.highest_bidder_id
    else '00000000-0000-0000-0000-000000000000'::uuid end as highest_bidder_id
from public.auctions a
cross join (select auth.uid() as id) me;

drop view if exists public.auctions_staff;
create view public.auctions_staff with (security_barrier = true) as
select a.* from public.auctions a
where (select public.has_role(auth.uid(), 'admin'));

-- These views run with the owner's rights, which skip row security. Supabase
-- grants full access to new views by default, so without this any member
-- could EDIT auctions through them.
revoke all on public.auctions_member, public.auctions_staff from public, anon, authenticated;
grant select on public.auctions_member, public.auctions_staff to authenticated;
grant select on public.auctions_member, public.auctions_staff to service_role;

-- The chat's read rule looked at subscriber_ids directly, which would break
-- chat for every member after step 2.
alter policy "auction messages read participants" on public.auction_messages
  using (
    user_id = auth.uid()
    or public.has_role(auth.uid(), 'admin')
    or public.is_auction_participant(auction_id));

commit;

notify pgrst, 'reload schema';

-- Check: can_read true, can_write false, on both rows.
select v as view_name,
       has_table_privilege('authenticated', 'public.' || v, 'select') as can_read,
       has_table_privilege('authenticated', 'public.' || v, 'insert, update, delete') as can_write
  from unnest(array['auctions_member', 'auctions_staff']) v;
