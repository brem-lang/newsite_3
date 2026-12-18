-- Maintenance mode pauses auction clocks.
--
-- Turning it on stamps maintenance_started_at. While it is on, the api function
-- starts and ends nothing by itself, and the site shows the clocks stopped at
-- that moment. Turning it off moves every live auction's end_time forward by
-- the time it was paused, in the same transaction, so each one continues with
-- exactly the time it had left. Scheduled starts that came due meanwhile happen
-- on the next tick, with their full duration.
--
-- start_time is left alone: it says when the round really started.
--
-- Run this before updating the api function and the site.

alter table public.site_settings add column if not exists maintenance_started_at timestamptz;

-- The auction guards only let the server move a clock. This runs inside a staff
-- member's request, so it clears the request claims while it works and then puts
-- them back. (Done in the body: postgres isn't a superuser on Supabase, so it may
-- not attach these settings to the function with SET.)
create or replace function public.resume_auction_clocks(_paused_at timestamptz)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.role', '', true);
  -- An auction staff started during the pause was only paused since its start.
  update public.auctions
     set end_time = end_time + (now() - greatest(_paused_at, coalesce(start_time, _paused_at)))
   where status = 'live' and end_time is not null;
  perform set_config('request.jwt.claims', v_claims, true);
  perform set_config('request.jwt.claim.role', v_role, true);
end $$;
revoke all on function public.resume_auction_clocks(timestamptz) from public, anon, authenticated;

create or replace function public.track_maintenance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  was_on boolean := tg_op = 'UPDATE' and coalesce(old.maintenance_mode, false);
begin
  -- Never taken from the caller.
  new.maintenance_started_at := case when tg_op = 'UPDATE' then old.maintenance_started_at end;
  if new.key is distinct from 'global' then
    return new;
  end if;
  if new.maintenance_mode and not was_on then
    new.maintenance_started_at := now();
  elsif was_on and not new.maintenance_mode then
    if old.maintenance_started_at is not null then
      perform public.resume_auction_clocks(old.maintenance_started_at);
    end if;
    new.maintenance_started_at := null;
  end if;
  return new;
end;
$$;
revoke all on function public.track_maintenance() from public, anon, authenticated;

-- Already switched on (it had no effect until now): the pause starts here.
drop trigger if exists track_maintenance on public.site_settings;
update public.site_settings
   set maintenance_started_at = now()
 where key = 'global' and maintenance_mode and maintenance_started_at is null;

create trigger track_maintenance before insert or update on public.site_settings
  for each row execute function public.track_maintenance();

notify pgrst, 'reload schema';
