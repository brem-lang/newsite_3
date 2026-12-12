-- Why a round was voided, kept on the auction so members can see it:
--   cancelled_by_admin       an admin cancelled it (optional note shown to members)
--   not_enough_participants  the minimum was not reached, so no winner
-- Set when the round is voided, cleared on relaunch.

alter table public.auctions
  add column if not exists void_reason text,
  add column if not exists void_note text,
  add column if not exists voided_at timestamptz;

alter table public.auctions drop constraint if exists auctions_void_reason_check;
alter table public.auctions
  add constraint auctions_void_reason_check
  check (void_reason is null or void_reason in ('cancelled_by_admin', 'not_enough_participants'));

grant select (void_reason, void_note, voided_at) on public.auctions to anon;

-- Backfill the auctions that are voided now from their latest auction.voided log.
update public.auctions a
set void_reason = l.details::jsonb ->> 'reason',
    void_note = nullif(l.details::jsonb ->> 'note', ''),
    voided_at = l.created_date
from (
  select distinct on (target_id) target_id, details, created_date
  from public.activity_logs
  where action = 'auction.voided'
  order by target_id, created_date desc
) l
where a.status = 'voided'
  and a.void_reason is null
  and l.target_id = a.id::text
  and l.details::jsonb ->> 'reason' in ('cancelled_by_admin', 'not_enough_participants');

-- Signed-out visitors read auctions through this view: append the new columns
-- (same columns and order as before, new ones at the end).
create or replace view public.auctions_public
with (security_invoker = on) as
select a.id, a.title, a.description, a.image_url, a.category_id, a.brand_id,
  a.entry_fee, a.max_subscribers, a.min_participants, a.start_price,
  a.current_price, a.bid_increment, a.target_price, a.duration_minutes,
  a.status, a.start_time, a.scheduled_start_time, a.end_time, a.featured,
  a.featured_order, a.round, a.mode, a.bid_fee, a.bids_per_participant,
  a.extra_bid_price, a.bid_rate_limit, a.bid_rate_window_minutes,
  a.min_round_minutes, a.pool_warn_pct, a.restart_count, a.max_restarts,
  a.anti_snipe_seconds, a.winner_name, a.paid, a.created_date, a.updated_date,
  a.subscriber_count,
  a.void_reason, a.void_note, a.voided_at
from public.auctions a
where not a.is_test;
