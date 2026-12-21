-- F-1, step 2 of 2: signed-in users can no longer read private auction columns
-- from the table (costs, participant ids, winner and leader ids, internal limits).
--
-- Run only AFTER 20270101000000_auction_views.sql AND the new front end are
-- live, at a quiet time, with a fresh backup. Tabs still open on the old version
-- can't load auctions until they are reloaded.
--
-- If something breaks: supabase/rollback/auctions_hide_private_columns_undo.sql
-- puts the old access back at once. No data is changed either way.
--
-- The columns kept are the ones signed-out visitors can already see, plus
-- market_price and max_extra_numbers. Live updates (Realtime) send only these.

begin;

do $$
begin
  if to_regclass('public.auctions_member') is null or to_regclass('public.auctions_staff') is null then
    raise exception 'Run 20270101000000_auction_views.sql first';
  end if;
end $$;

revoke select on public.auctions from public, anon, authenticated;

grant select (
  id, title, description, image_url, category_id, brand_id, entry_fee,
  max_subscribers, min_participants, start_price, current_price, bid_increment,
  target_price, duration_minutes, status, start_time, scheduled_start_time,
  end_time, featured, featured_order, round, mode, bid_fee, bids_per_participant,
  extra_bid_price, bid_rate_limit, bid_rate_window_minutes, min_round_minutes,
  pool_warn_pct, restart_count, max_restarts, anti_snipe_seconds, winner_name,
  paid, created_date, updated_date, subscriber_count, is_test,
  void_reason, void_note, voided_at
) on public.auctions to anon, authenticated;
grant select (market_price, max_extra_numbers) on public.auctions to authenticated;

-- Stop, changing nothing, if a private column is still readable (for example
-- because another database user granted it).
do $$
declare
  open_cols text;
begin
  select string_agg(r || '.' || c, ', ') into open_cols
    from unnest(array['anon', 'authenticated']) r,
         unnest(array['cost_price', 'other_cost', 'subscriber_ids', 'winner_id', 'highest_bidder_id',
                      'winner_notified', 'created_by', 'hold_retry_minutes', 'max_submissions_per_user',
                      'max_submissions_per_request', 'submission_cooldown_seconds']) c
   where has_column_privilege(r, 'public.auctions', c, 'select');
  if open_cols is not null then
    raise exception 'Still readable, nothing was changed: %', open_cols;
  end if;
end $$;

commit;

notify pgrst, 'reload schema';

-- Check: must return no rows with a private column.
select a.attname as readable_by_members
  from pg_attribute a
 where a.attrelid = 'public.auctions'::regclass and a.attnum > 0 and not a.attisdropped
   and has_column_privilege('authenticated', 'public.auctions', a.attname, 'select')
   and a.attname in ('cost_price', 'other_cost', 'subscriber_ids', 'winner_id', 'highest_bidder_id');
