-- Staff and participants are separate kinds of account.
--
--   participant  a customer: joins, bids, tops up, wins.
--   staff        works in /admin with the permissions of one role. Never plays.
--
-- profiles.account_type says which one an account is. A staff member whose
-- access was removed stays 'staff' (without the admin role, and suspended), so
-- they never turn into a customer. Only a super admin, through the api
-- function, changes account_type, staff_role or is_super.
--
-- The permissions on the Roles page used to bind only the api function: row
-- policies let ANY staff account write to nearly every table directly. They now
-- check the same capabilities.

-- 1. Account type ------------------------------------------------------------
alter table public.profiles add column if not exists account_type text not null default 'participant'
  check (account_type in ('participant', 'staff'));
create index if not exists profiles_account_type_idx on public.profiles (account_type, created_date desc);

update public.profiles p
   set account_type = 'staff', staff_role = coalesce(nullif(p.staff_role, ''), 'admin')
 where exists (select 1 from public.user_roles r where r.user_id = p.id and r.role = 'admin');

-- 2. Who is staff, and what they may do --------------------------------------
-- A suspended staff account loses every staff right at once.
create or replace function public.has_role(_user_id uuid, _role app_role)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
     and (_role <> 'admin' or not exists (select 1 from public.profiles where id = _user_id and paused))
$$;

-- Every role has a fixed slug; profiles.staff_role stores it, so renaming a
-- role never changes what its members can do.
create or replace function public.roles_guard()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  base text;
  n int := 1;
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.profiles where staff_role in (old.slug, old.name)) then
      raise exception 'This role is still assigned to staff. Change their role first.' using errcode = '23503';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.slug is not null then
    new.slug := old.slug;
    return new;
  end if;
  base := coalesce(nullif(trim(both '_' from regexp_replace(lower(coalesce(new.slug, new.name, '')), '[^a-z0-9]+', '_', 'g')), ''), 'role');
  new.slug := base;
  while exists (select 1 from public.roles where slug = new.slug and id <> new.id) loop
    n := n + 1;
    new.slug := base || '_' || n;
  end loop;
  return new;
end $$;
drop trigger if exists roles_guard on public.roles;
create trigger roles_guard before insert or update or delete on public.roles
  for each row execute function public.roles_guard();

create or replace function public.has_admin_capability(_user_id uuid, _key text)
returns boolean language plpgsql stable security definer set search_path to 'public' as $$
declare
  p public.profiles;
  r public.roles;
  wanted text;
  granted boolean;
begin
  if _user_id is null then return false; end if;
  select * into p from public.profiles where id = _user_id;
  if not found then return false; end if;
  if coalesce(p.is_super, false) then return true; end if;
  if not public.has_role(_user_id, 'admin') then return false; end if;

  -- No named staff role: the built-in admin role applies.
  wanted := coalesce(nullif(p.staff_role, ''), 'admin');
  select * into r from public.roles where slug = wanted or name = wanted
   order by (slug = wanted) desc limit 1;
  -- An unknown role grants nothing (it used to grant everything).
  if not found then return false; end if;

  select rc.allowed into granted from public.role_capabilities rc
   where rc.role_id = r.id and rc.capability_key = _key;
  if granted is not null then return granted; end if;

  return exists (select 1 from public.admin_capabilities c where c.key = _key and c.min_level <= r.level);
end $$;

-- True when the signed-in staff member holds any of the capabilities.
create or replace function public.staff_can(variadic _keys text[])
returns boolean language sql stable security definer set search_path to 'public' as $$
  select auth.uid() is not null
     and exists (select 1 from unnest(_keys) k where public.has_admin_capability(auth.uid(), k))
$$;
revoke all on function public.staff_can(text[]) from public, anon;
grant execute on function public.staff_can(text[]) to authenticated, service_role;

-- Uploads, for the sections that have images.
create or replace function public.can_manage_media(_uid uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.has_admin_capability(_uid, 'auctions.manage')
      or public.has_admin_capability(_uid, 'system.manage')
      or public.has_admin_capability(_uid, 'payments.approve')
$$;
alter policy "auction images staff insert" on storage.objects
  with check (bucket_id = 'auction-images' and public.can_manage_media(auth.uid()));
alter policy "auction images staff update" on storage.objects
  using (bucket_id = 'auction-images' and public.can_manage_media(auth.uid()));
alter policy "auction images staff delete" on storage.objects
  using (bucket_id = 'auction-images' and public.can_manage_media(auth.uid()));

-- 3. Protected profile columns -----------------------------------------------
create or replace function public.protect_profile_columns()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  me uuid := auth.uid();
  own boolean;
begin
  -- The api function (service role) and super admins are trusted.
  if me is null or public.caller_is_super() then return new; end if;

  if tg_op = 'INSERT' then
    new.is_super := false;
    new.staff_role := null;
    new.account_type := 'participant';
    new.paused := false;
    new.permissions := '{}'::jsonb;
    new.verification_status := 'pending';
    new.verification_note := null;
    return new;
  end if;

  own := old.id = me;
  if not own and old.account_type = 'staff' then
    raise exception 'Only a super admin can edit staff accounts' using errcode = '42501';
  end if;
  new.id := old.id;
  new.is_super := old.is_super;
  new.staff_role := old.staff_role;
  new.account_type := old.account_type;
  if own or not public.staff_can('users.suspend') then new.paused := old.paused; end if;
  if own or not public.staff_can('users.edit') then new.permissions := old.permissions; end if;
  if own or not public.staff_can('users.verify') then
    new.verification_note := old.verification_note;
    -- Nobody verifies themselves; a rejected member may go back to pending.
    if old.verification_status = 'verified' or new.verification_status is distinct from 'pending' then
      new.verification_status := old.verification_status;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists protect_profile_columns on public.profiles;
create trigger protect_profile_columns before insert or update on public.profiles
  for each row execute function public.protect_profile_columns();

-- 4. Staff never play --------------------------------------------------------
-- The api function refuses first with a readable message; this is the backstop.
create or replace function public.guard_staff_participation()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if exists (select 1 from public.profiles where id = new.user_id and account_type = 'staff') then
    raise exception 'staff_cannot_participate' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists guard_staff_participation on public.bids;
create trigger guard_staff_participation before insert on public.bids
  for each row execute function public.guard_staff_participation();
drop trigger if exists guard_staff_participation on public.wallet_transactions;
create trigger guard_staff_participation before insert on public.wallet_transactions
  for each row execute function public.guard_staff_participation();

-- 5. Direct writes follow the role's permissions -----------------------------
alter policy "auctions admin insert" on public.auctions with check ((select public.staff_can('auctions.manage')));
alter policy "auctions admin update" on public.auctions using ((select public.staff_can('auctions.manage')));
alter policy "auctions admin delete" on public.auctions using ((select public.staff_can('auctions.manage')));
alter policy "brands admin insert" on public.brands with check ((select public.staff_can('auctions.manage')));
alter policy "brands admin update" on public.brands using ((select public.staff_can('auctions.manage')));
alter policy "brands admin delete" on public.brands using ((select public.staff_can('auctions.manage')));
alter policy "categories admin insert" on public.categories with check ((select public.staff_can('auctions.manage')));
alter policy "categories admin update" on public.categories using ((select public.staff_can('auctions.manage')));
alter policy "categories admin delete" on public.categories using ((select public.staff_can('auctions.manage')));
alter policy "contents admin insert" on public.contents with check ((select public.staff_can('system.manage')));
alter policy "contents admin update" on public.contents using ((select public.staff_can('system.manage')));
alter policy "contents admin delete" on public.contents using ((select public.staff_can('system.manage')));
alter policy "pages admin insert" on public.pages with check ((select public.staff_can('system.manage')));
alter policy "pages admin update" on public.pages using ((select public.staff_can('system.manage')));
alter policy "pages admin delete" on public.pages using ((select public.staff_can('system.manage')));
alter policy "payment_methods admin insert" on public.payment_methods with check ((select public.staff_can('payments.approve')));
alter policy "payment_methods admin update" on public.payment_methods using ((select public.staff_can('payments.approve')));
alter policy "payment_methods admin delete" on public.payment_methods using ((select public.staff_can('payments.approve')));
alter policy "shipping_methods admin insert" on public.shipping_methods with check ((select public.staff_can('fulfilment.manage')));
alter policy "shipping_methods admin update" on public.shipping_methods using ((select public.staff_can('fulfilment.manage')));
alter policy "shipping_methods admin delete" on public.shipping_methods using ((select public.staff_can('fulfilment.manage')));
alter policy "site_settings admin insert" on public.site_settings with check ((select public.staff_can('system.manage')));
alter policy "site_settings admin update" on public.site_settings using ((select public.staff_can('system.manage')));
alter policy "site_settings admin delete" on public.site_settings using ((select public.staff_can('system.manage')));
alter policy "themes admin insert" on public.themes with check ((select public.staff_can('system.manage')));
alter policy "themes admin update" on public.themes using ((select public.staff_can('system.manage')));
alter policy "themes admin delete" on public.themes using ((select public.staff_can('system.manage')));
alter policy "wallet_transactions admin insert" on public.wallet_transactions with check ((select public.staff_can('payments.approve')));
alter policy "wallet_transactions admin update" on public.wallet_transactions using ((select public.staff_can('payments.approve')));
alter policy "wallet_transactions admin delete" on public.wallet_transactions using ((select public.staff_can('payments.approve')));
alter policy "bids admin insert" on public.bids with check ((select public.caller_is_super()));
alter policy "bids admin update" on public.bids using ((select public.caller_is_super()));
alter policy "bids admin delete" on public.bids using ((select public.caller_is_super()));
alter policy "fulfilments admin update" on public.fulfilments using ((select public.staff_can('fulfilment.manage')));
alter policy "fulfilments admin delete" on public.fulfilments using ((select public.staff_can('fulfilment.manage')));
alter policy "refund_requests admin update" on public.refund_requests using ((select public.staff_can('refunds.resolve')));
alter policy "refund_requests admin delete" on public.refund_requests using ((select public.staff_can('refunds.resolve')));
alter policy "reports admin update" on public.reports using ((select public.staff_can('support.manage')));
alter policy "reports admin delete" on public.reports using ((select public.staff_can('support.manage')));
alter policy "support_tickets admin update" on public.support_tickets using ((select public.staff_can('support.manage')));
alter policy "support_tickets admin delete" on public.support_tickets using ((select public.staff_can('support.manage')));
alter policy "auction messages admin delete" on public.auction_messages using ((select public.staff_can('auctions.manage', 'support.manage')));
alter policy "api_keys admin all" on public.api_keys using ((select public.staff_can('system.manage'))) with check ((select public.staff_can('system.manage')));
alter policy "coupons admin all" on public.coupons using ((select public.staff_can('finance.view'))) with check ((select public.staff_can('finance.view')));
alter policy "payment_method_credentials admin all" on public.payment_method_credentials using ((select public.staff_can('payments.approve'))) with check ((select public.staff_can('payments.approve')));
alter policy "templates admin all" on public.templates using ((select public.staff_can('messaging.send'))) with check ((select public.staff_can('messaging.send')));
alter policy "Admins manage auction cost items" on public.auction_cost_items using ((select public.staff_can('finance.view', 'auctions.manage'))) with check ((select public.staff_can('finance.view', 'auctions.manage')));
alter policy "Admins manage auction finance overrides" on public.auction_finance_overrides using ((select public.staff_can('finance.view', 'auctions.manage'))) with check ((select public.staff_can('finance.view', 'auctions.manage')));
alter policy "Admins write auction finance changes" on public.auction_finance_changes with check ((select public.staff_can('finance.view', 'auctions.manage')));
drop policy "roles admin all" on public.roles;
create policy "roles staff read" on public.roles for select to authenticated using ((select public.has_role((select auth.uid()), 'admin')));
create policy "roles staff insert" on public.roles for insert to authenticated with check ((select public.caller_is_super()));
create policy "roles staff update" on public.roles for update to authenticated using ((select public.caller_is_super())) with check ((select public.caller_is_super()));
create policy "roles staff delete" on public.roles for delete to authenticated using ((select public.caller_is_super()));
drop policy "activity_logs admin all" on public.activity_logs;
create policy "activity_logs staff read" on public.activity_logs for select to authenticated using ((select public.has_role((select auth.uid()), 'admin')));
create policy "activity_logs staff insert" on public.activity_logs for insert to authenticated with check ((select public.has_role((select auth.uid()), 'admin')));
create policy "activity_logs staff update" on public.activity_logs for update to authenticated using ((select public.caller_is_super())) with check ((select public.caller_is_super()));
create policy "activity_logs staff delete" on public.activity_logs for delete to authenticated using ((select public.caller_is_super()));
drop policy "participant_notes admin all" on public.participant_notes;
create policy "participant_notes staff read" on public.participant_notes for select to authenticated using ((select public.has_role((select auth.uid()), 'admin')));
create policy "participant_notes staff insert" on public.participant_notes for insert to authenticated with check ((select public.staff_can('users.edit', 'support.manage')));
create policy "participant_notes staff update" on public.participant_notes for update to authenticated using ((select public.staff_can('users.edit', 'support.manage'))) with check ((select public.staff_can('users.edit', 'support.manage')));
create policy "participant_notes staff delete" on public.participant_notes for delete to authenticated using ((select public.staff_can('users.edit', 'support.manage')));
alter policy "profiles update own or admin" on public.profiles
  using (id = (select auth.uid()) or (select public.staff_can('users.edit')));
alter policy "profiles delete admin" on public.profiles using ((select public.caller_is_super()));
alter policy "fulfilments create winner or admin" on public.fulfilments
  with check (winner_id = (select auth.uid()) or (select public.staff_can('fulfilment.manage')));
alter policy "refund_requests create own or admin" on public.refund_requests
  with check (user_id = (select auth.uid()) or (select public.staff_can('refunds.resolve')));
alter policy "support_tickets create own or admin" on public.support_tickets
  with check (user_id = (select auth.uid()) or (select public.staff_can('support.manage')));
-- Panels that message a member about their own work, not only Broadcast.
alter policy "notifications create own or admin" on public.notifications
  with check (user_id = (select auth.uid()) or (select public.staff_can('messaging.send', 'support.manage', 'refunds.resolve', 'users.verify', 'winners.manage', 'auctions.manage')));
alter policy "notifications update own or admin" on public.notifications
  using (user_id = (select auth.uid()) or (select public.staff_can('messaging.send')));
alter policy "notifications delete own or admin" on public.notifications
  using (user_id = (select auth.uid()) or (select public.staff_can('messaging.send')));

-- 6. Overview: member figures count participants only ------------------------
CREATE OR REPLACE FUNCTION public.admin_dashboard(_from timestamp with time zone, _to timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_entry_fees numeric := 0;
  v_bid_fees numeric := 0;
  v_extra_bids numeric := 0;
  v_winner_payment numeric := 0;
  v_refunds numeric := 0;
  v_deposits numeric := 0;
  v_product_cost numeric := 0;
  v_other_cost numeric := 0;
  v_item_cost numeric := 0;
  v_income numeric := 0;
  v_costs numeric := 0;
  v_live integer := 0;
  v_open integer := 0;
  v_ended integer := 0;
  v_unpaid integer := 0;
  v_unpaid_amount numeric := 0;
  v_pending_verifications integer := 0;
  v_pending_topups integer := 0;
  v_open_tickets integer := 0;
  v_pending_refunds integer := 0;
  v_new_users integer := 0;
  v_bids integer := 0;
  v_seats integer := 0;
  v_series jsonb := '[]'::jsonb;
begin
  perform public.admin_dashboard_guard();

  select
    coalesce(sum(case when w.type = 'subscription' then abs(w.amount) else 0 end), 0),
    coalesce(sum(case when w.type = 'bid_fee' then abs(w.amount) else 0 end), 0),
    coalesce(sum(case when w.type = 'bid_credits' then abs(w.amount) else 0 end), 0),
    coalesce(sum(case when w.type = 'winning_bid' then abs(w.amount) else 0 end), 0),
    coalesce(sum(case when w.type = 'refund' then abs(w.amount) else 0 end), 0),
    coalesce(sum(case when w.type in ('topup', 'deposit') then abs(w.amount) else 0 end), 0)
  into v_entry_fees, v_bid_fees, v_extra_bids, v_winner_payment, v_refunds, v_deposits
  from public.wallet_transactions w
  where w.status = 'confirmed' and not w.is_test and w.created_date >= _from and w.created_date < _to;

  select
    coalesce(sum(case when (a.winner_id is not null or a.winner_name is not null) then a.cost_price else 0 end), 0),
    coalesce(sum(case when (a.winner_id is not null or a.winner_name is not null) then a.other_cost else 0 end), 0)
  into v_product_cost, v_other_cost
  from public.auctions a
  where not a.is_test and a.created_date >= _from and a.created_date < _to;

  select coalesce(sum(abs(ci.amount)), 0) into v_item_cost
  from public.auction_cost_items ci
  join public.auctions a on a.id = ci.auction_id
  where not a.is_test and a.created_date >= _from and a.created_date < _to;

  v_income := v_entry_fees + v_bid_fees + v_extra_bids + v_winner_payment;
  v_costs := v_product_cost + v_other_cost + v_item_cost + v_refunds;

  select
    count(*) filter (where a.status = 'live'),
    count(*) filter (where a.status = 'open'),
    count(*) filter (where a.status = 'ended' and a.updated_date >= _from and a.updated_date < _to),
    coalesce(sum(coalesce(array_length(a.subscriber_ids, 1), 0)) filter (where a.created_date >= _from and a.created_date < _to), 0)
  into v_live, v_open, v_ended, v_seats
  from public.auctions a
  where not a.is_test;

  select count(*), coalesce(sum(wp.amount), 0) into v_unpaid, v_unpaid_amount
  from public.winner_payments wp
  where wp.status <> 'paid'
    and not exists (select 1 from public.auctions a where a.id = wp.auction_id and a.is_test);

  select count(*) into v_pending_verifications from public.profiles p
  where coalesce(p.verification_status, 'pending') = 'pending' and not p.is_test and p.account_type = 'participant';

  select count(*) into v_pending_topups from public.wallet_transactions w
  where w.status = 'pending' and w.type in ('topup', 'deposit') and not w.is_test;

  select count(*) into v_open_tickets from public.support_tickets s where s.status <> 'closed';

  select count(*) into v_pending_refunds from public.refund_requests r where r.status = 'pending';

  select count(*) into v_new_users from public.profiles p
  where not p.is_test and p.account_type = 'participant' and p.created_date >= _from and p.created_date < _to;

  select count(*) into v_bids from public.bids b
  where b.archived = false and b.created_date >= _from and b.created_date < _to
    and not exists (select 1 from public.auctions a where a.id = b.auction_id and a.is_test);

  select coalesce(jsonb_agg(row_to_json(s) order by s.day), '[]'::jsonb) into v_series
  from (
    select
      d::date as day,
      coalesce((
        select sum(abs(w.amount)) from public.wallet_transactions w
        where w.status = 'confirmed' and not w.is_test
          and w.type in ('subscription','bid_fee','bid_credits','winning_bid')
          and w.created_date >= d and w.created_date < d + interval '1 day'
      ), 0) as income,
      coalesce((
        select sum(abs(w.amount)) from public.wallet_transactions w
        where w.status = 'confirmed' and not w.is_test and w.type = 'refund'
          and w.created_date >= d and w.created_date < d + interval '1 day'
      ), 0) as refunds,
      coalesce((
        select sum(abs(w.amount)) from public.wallet_transactions w
        where w.status = 'confirmed' and not w.is_test and w.type in ('topup','deposit')
          and w.created_date >= d and w.created_date < d + interval '1 day'
      ), 0) as deposits,
      coalesce((
        select count(*) from public.bids b
        where b.archived = false and b.created_date >= d and b.created_date < d + interval '1 day'
          and not exists (select 1 from public.auctions a where a.id = b.auction_id and a.is_test)
      ), 0) as bids,
      coalesce((
        select count(*) from public.profiles p
        where not p.is_test and p.account_type = 'participant' and p.created_date >= d and p.created_date < d + interval '1 day'
      ), 0) as users
    from generate_series(date_trunc('day', _from), date_trunc('day', _to - interval '1 second'), interval '1 day') as d
  ) s;

  return jsonb_build_object(
    'from', _from, 'to', _to,
    'entry_fees', round(v_entry_fees, 2),
    'bid_fees', round(v_bid_fees, 2),
    'extra_bids', round(v_extra_bids, 2),
    'winner_payment', round(v_winner_payment, 2),
    'refunds', round(v_refunds, 2),
    'deposits', round(v_deposits, 2),
    'income', round(v_income, 2),
    'product_cost', round(v_product_cost, 2),
    'other_cost', round(v_other_cost, 2),
    'item_cost', round(v_item_cost, 2),
    'costs', round(v_costs, 2),
    'net', round(v_income - v_costs, 2),
    'margin', case when v_income > 0 then round(((v_income - v_costs) / v_income) * 100, 1) else 0 end,
    'arpu', case when v_seats > 0 then round(v_income / v_seats, 2) else 0 end,
    'seats', v_seats,
    'live_auctions', v_live,
    'open_auctions', v_open,
    'ended_auctions', v_ended,
    'unpaid_wins', v_unpaid,
    'unpaid_amount', round(v_unpaid_amount, 2),
    'pending_verifications', v_pending_verifications,
    'pending_topups', v_pending_topups,
    'open_tickets', v_open_tickets,
    'pending_refunds', v_pending_refunds,
    'new_users', v_new_users,
    'bids', v_bids,
    'series', v_series
  );
end;
$function$;
