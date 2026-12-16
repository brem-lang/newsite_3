-- Email builder, phase 3 (EMAIL-BUILDER-PLAN.md): sending announcements.
--
-- A campaign is one send of one saved design. It keeps its own copy of the
-- design and one row per recipient. The api function's "emailTick" job claims
-- a few waiting rows a minute, so nothing depends on an open browser tab.
--
-- Who can get announcements (email_subscribers): identity-verified members who
-- turned them on, with a confirmed address. Never staff, test accounts or
-- paused members. It is checked when a campaign starts and again for each
-- email just before it goes out.

-- 1. The member's choice -----------------------------------------------------
alter table public.profiles add column if not exists marketing_emails boolean not null default false;
-- When it was last turned on or off.
alter table public.profiles add column if not exists marketing_emails_at timestamptz;

-- Only the member (or their unsubscribe link, through the api function) may
-- change it. Staff edits to a profile leave it as it was.
create or replace function public.guard_marketing_emails()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if tg_op = 'INSERT' then
    new.marketing_emails_at := case when new.marketing_emails then now() end;
    return new;
  end if;
  if auth.uid() is not null and auth.uid() <> old.id then
    new.marketing_emails := old.marketing_emails;
  end if;
  new.marketing_emails_at := case
    when new.marketing_emails is distinct from old.marketing_emails then now()
    else old.marketing_emails_at end;
  return new;
end $$;
drop trigger if exists guard_marketing_emails on public.profiles;
create trigger guard_marketing_emails before insert or update on public.profiles
  for each row execute function public.guard_marketing_emails();

-- Same as 20261114000000, plus the "Send me offers and news" box at sign-up.
create or replace function public.handle_new_user()
 returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  insert into public.profiles (id, email, full_name, first_name, last_name, country, country_code, phone, whatsapp_country_code, whatsapp_number, marketing_emails)
  values (
    new.id, new.email,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name',
      nullif(trim(concat_ws(' ', new.raw_user_meta_data->>'first_name', new.raw_user_meta_data->>'last_name')), '')),
    new.raw_user_meta_data->>'first_name', new.raw_user_meta_data->>'last_name',
    new.raw_user_meta_data->>'country', new.raw_user_meta_data->>'country_code',
    new.raw_user_meta_data->>'phone', new.raw_user_meta_data->>'whatsapp_country_code',
    new.raw_user_meta_data->>'whatsapp_number',
    coalesce(new.raw_user_meta_data->>'marketing_emails', '') = 'true')
  on conflict (id) do nothing;
  -- Staff roles are granted by an admin only.
  insert into public.user_roles (user_id, role) values (new.id, 'user') on conflict do nothing;
  return new;
end; $function$;

-- 2. Tables ------------------------------------------------------------------
-- The secret in each member's unsubscribe link. Server only.
create table if not exists public.email_unsubscribe_tokens (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  token text not null unique default encode(extensions.gen_random_bytes(24), 'hex'),
  created_date timestamptz not null default now()
);
alter table public.email_unsubscribe_tokens enable row level security;
revoke all on public.email_unsubscribe_tokens from anon, authenticated;
grant all on public.email_unsubscribe_tokens to service_role;

create table if not exists public.email_campaigns (
  id uuid primary key default gen_random_uuid(),
  template_id uuid references public.email_templates(id) on delete set null,
  name text not null,
  subject text not null,
  -- Copy of the design, so later edits don't change what is being sent.
  design jsonb not null,
  audience text not null check (audience in ('all', 'winners', 'auction')),
  auction_id uuid,
  auction_title text,
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'sent', 'cancelled')),
  scheduled_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  -- Kept up to date by sync_email_campaigns().
  total integer not null default 0,
  sent integer not null default 0,
  failed integer not null default 0,
  skipped integer not null default 0,
  -- Why sending is on hold, e.g. the mail server can't be reached.
  last_error text,
  created_by uuid,
  created_date timestamptz not null default now(),
  updated_date timestamptz not null default now(),
  constraint email_campaigns_auction check ((audience = 'auction') = (auction_id is not null))
);
create index if not exists email_campaigns_created_idx on public.email_campaigns (created_date desc);
create index if not exists email_campaigns_active_idx on public.email_campaigns (status) where status in ('scheduled', 'sending');
drop trigger if exists touch_email_campaigns on public.email_campaigns;
create trigger touch_email_campaigns before update on public.email_campaigns
  for each row execute function public.touch_updated_date();

-- Staff read campaigns; only the api function writes them.
alter table public.email_campaigns enable row level security;
revoke all on public.email_campaigns from anon, authenticated;
grant select on public.email_campaigns to authenticated;
grant all on public.email_campaigns to service_role;
drop policy if exists "email_campaigns staff read" on public.email_campaigns;
create policy "email_campaigns staff read" on public.email_campaigns for select to authenticated
  using ((select public.staff_can('messaging.send')));

create table if not exists public.email_campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.email_campaigns(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  email text not null,
  -- skipped = unsubscribed, unverified, ... between the start and their turn.
  status text not null default 'waiting' check (status in ('waiting', 'sending', 'sent', 'failed', 'skipped', 'cancelled')),
  error text,
  claimed_at timestamptz,
  finished_at timestamptz,
  -- Nobody gets the same campaign twice.
  unique (campaign_id, user_id)
);
create index if not exists email_campaign_recipients_status_idx on public.email_campaign_recipients (campaign_id, status);
create index if not exists email_campaign_recipients_user_idx on public.email_campaign_recipients (user_id);
create index if not exists email_campaign_recipients_sending_idx on public.email_campaign_recipients (claimed_at) where status = 'sending';
alter table public.email_campaign_recipients enable row level security;
revoke all on public.email_campaign_recipients from anon, authenticated;
grant all on public.email_campaign_recipients to service_role;

-- 3. Who gets it -------------------------------------------------------------
create or replace function public.email_subscribers()
returns table (user_id uuid, email text, first_name text, full_name text)
language sql stable security definer set search_path to 'public' as $$
  select p.id, u.email::text, p.first_name, p.full_name
    from public.profiles p
    join auth.users u on u.id = p.id
   where p.marketing_emails
     and p.verification_status = 'verified'
     and p.account_type = 'participant'
     and not coalesce(p.is_test, false)
     and not coalesce(p.paused, false)
     and u.email_confirmed_at is not null
     and coalesce(u.email, '') <> ''
$$;

create or replace function public.email_audience(_audience text, _auction_id uuid default null)
returns table (user_id uuid, email text)
language sql stable security definer set search_path to 'public' as $$
  select s.user_id, s.email
    from public.email_subscribers() s
   where case _audience
     when 'all' then true
     when 'winners' then s.user_id in (
       select a.winner_id from public.auctions a where a.winner_id is not null
       union
       select r.winner_id from public.auction_rounds r where r.winner_id is not null and r.outcome = 'won')
     when 'auction' then s.user_id::text in (
       select unnest(a.subscriber_ids) from public.auctions a where a.id = _auction_id)
     else false end
$$;

create or replace function public.email_audience_count(_audience text, _auction_id uuid default null)
returns integer language sql stable security definer set search_path to 'public' as $$
  select count(*)::int from public.email_audience(_audience, _auction_id)
$$;

-- 4. Sending -----------------------------------------------------------------
-- Campaigns whose time has come: list their recipients and start sending.
create or replace function public.start_due_email_campaigns()
returns void language plpgsql security definer set search_path to 'public' as $$
declare
  c public.email_campaigns;
  n integer;
begin
  for c in
    select * from public.email_campaigns
     where status = 'scheduled' and scheduled_at <= now()
     order by scheduled_at
     for update skip locked
  loop
    insert into public.email_campaign_recipients (campaign_id, user_id, email)
    select c.id, a.user_id, a.email from public.email_audience(c.audience, c.auction_id) a
    on conflict (campaign_id, user_id) do nothing;
    get diagnostics n = row_count;

    insert into public.email_unsubscribe_tokens (user_id)
    select r.user_id from public.email_campaign_recipients r where r.campaign_id = c.id
    on conflict (user_id) do nothing;

    update public.email_campaigns
       set status = 'sending', started_at = now(), total = n
     where id = c.id;
  end loop;
end $$;

-- Recounts campaigns in progress and closes the finished ones.
create or replace function public.sync_email_campaigns()
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  -- The job stopped in the middle of these. They may have gone out, so they
  -- are not sent again.
  update public.email_campaign_recipients
     set status = 'failed', error = 'Interrupted while sending', finished_at = now()
   where status = 'sending' and claimed_at < now() - interval '10 minutes';

  with counts as (
    select c.id,
           count(r.id) filter (where r.status = 'sent') as sent,
           count(r.id) filter (where r.status = 'failed') as failed,
           count(r.id) filter (where r.status = 'skipped') as skipped,
           count(r.id) filter (where r.status in ('waiting', 'sending')) as remaining
      from public.email_campaigns c
      left join public.email_campaign_recipients r on r.campaign_id = c.id
     where c.status = 'sending'
        or (c.status = 'cancelled' and c.finished_at > now() - interval '1 hour')
     group by c.id)
  update public.email_campaigns c
     set sent = n.sent, failed = n.failed, skipped = n.skipped,
         status = case when c.status = 'sending' and n.remaining = 0 then 'sent' else c.status end,
         finished_at = case when c.status = 'sending' and n.remaining = 0 then now() else c.finished_at end
    from counts n
   where n.id = c.id;
end $$;

-- Takes the next few emails to send. A row is marked before it is sent, so two
-- runs at once, or a crash, can't send it twice.
create or replace function public.claim_campaign_emails(_limit integer)
returns table (id uuid, campaign_id uuid, email text, first_name text, full_name text, token text)
language plpgsql security definer set search_path to 'public' as $$
#variable_conflict use_column
begin
  -- No longer subscribed, verified, active, ...
  update public.email_campaign_recipients r
     set status = 'skipped', finished_at = now()
    from public.email_campaigns c
   where c.id = r.campaign_id and c.status = 'sending' and r.status = 'waiting'
     and r.user_id not in (select s.user_id from public.email_subscribers() s);

  return query
  with next as (
    select r.id
      from public.email_campaign_recipients r
      join public.email_campaigns c on c.id = r.campaign_id
     where c.status = 'sending' and r.status = 'waiting'
     order by c.started_at, r.id
     limit greatest(_limit, 0)
     for update of r skip locked),
  claimed as (
    update public.email_campaign_recipients r
       set status = 'sending', claimed_at = now(), email = s.email
      from next n, public.email_subscribers() s
     where r.id = n.id and s.user_id = r.user_id and r.status = 'waiting'
    returning r.id, r.campaign_id, r.user_id, r.email, s.first_name, s.full_name)
  select k.id, k.campaign_id, k.email, k.first_name, k.full_name, t.token
    from claimed k
    join public.email_unsubscribe_tokens t on t.user_id = k.user_id;
end $$;

-- Stops a campaign. Emails already being sent still go out.
create or replace function public.cancel_email_campaign(_id uuid)
returns boolean language plpgsql security definer set search_path to 'public' as $$
begin
  update public.email_campaigns
     set status = 'cancelled', finished_at = now(), last_error = null
   where id = _id and status in ('scheduled', 'sending');
  if not found then return false; end if;
  update public.email_campaign_recipients
     set status = 'cancelled', finished_at = now()
   where campaign_id = _id and status = 'waiting';
  return true;
end $$;

-- The unsubscribe link. False when the link isn't one of ours.
create or replace function public.unsubscribe_marketing(_token text)
returns boolean language plpgsql security definer set search_path to 'public' as $$
declare
  v_user uuid;
begin
  select user_id into v_user from public.email_unsubscribe_tokens where token = _token;
  if v_user is null then return false; end if;
  update public.profiles set marketing_emails = false where id = v_user and marketing_emails;
  return true;
end $$;

-- 5. The job -----------------------------------------------------------------
insert into public.cron_tokens (name, token)
values ('email_tick', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (name) do nothing;

create or replace function public.run_email_tick()
returns bigint language plpgsql security definer set search_path = public, extensions as $$
begin
  -- Nothing to send: don't call the function.
  if not exists (select 1 from public.email_campaigns
                  where status = 'sending' or (status = 'scheduled' and scheduled_at <= now()))
     and not exists (select 1 from public.email_campaign_recipients where status = 'sending') then
    return null;
  end if;
  return net.http_post(
    url := 'http://kong:8000/functions/v1/api',
    body := jsonb_build_object('name', 'emailTick'),
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-tick-token', (select token from public.cron_tokens where name = 'email_tick')),
    timeout_milliseconds := 55000);
end $$;

-- Server only: these read addresses and tokens, or send email.
do $$
declare
  f text;
begin
  foreach f in array array[
    'guard_marketing_emails()', 'email_subscribers()', 'email_audience(text, uuid)', 'email_audience_count(text, uuid)',
    'start_due_email_campaigns()', 'sync_email_campaigns()', 'claim_campaign_emails(integer)',
    'cancel_email_campaign(uuid)', 'unsubscribe_marketing(text)', 'run_email_tick()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

select cron.unschedule(jobid) from cron.job where jobname = 'email-tick';
select cron.schedule('email-tick', '* * * * *', 'select public.run_email_tick()');

notify pgrst, 'reload schema';
