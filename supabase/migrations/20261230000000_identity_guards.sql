-- Identity guards (ADDITIONAL-SECURITY-PLAN.md, phase 2 items 1, 2 and 4).
--   1. profiles.email always follows the login email in auth.users.
--   2. Chat names are set by the database, never by the browser and never an
--      email address. Only members who joined an auction can post in its chat.
--   3. Sign-up details have a maximum length.

-- 1. Email ------------------------------------------------------------------

create or replace function public.profile_email_from_login()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  login_email text;
begin
  -- Only browser requests: the api function and GoTrue have no auth.uid().
  if auth.uid() is null then return new; end if;
  if tg_op = 'UPDATE' and new.email is not distinct from old.email then return new; end if;
  select u.email into login_email from auth.users u where u.id = new.id;
  if found then
    new.email := login_email;
  elsif tg_op = 'UPDATE' then
    new.email := old.email;
  end if;
  return new;
end $$;

drop trigger if exists profile_email_from_login on public.profiles;
create trigger profile_email_from_login before insert or update on public.profiles
  for each row execute function public.profile_email_from_login();

-- GoTrue changes auth.users.email only after the new address is confirmed.
create or replace function public.sync_profile_email()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.sync_profile_email();

-- Correct profiles that were already changed.
update public.profiles p set email = u.email
  from auth.users u
 where u.id = p.id and lower(p.email) is distinct from lower(u.email);

-- 2. Chat -------------------------------------------------------------------

create or replace function public.set_chat_author_name()
returns trigger language plpgsql security definer set search_path to '' as $$
declare
  member_name text;
begin
  select nullif(btrim(p.full_name), '') into member_name
    from public.profiles p where p.id = new.user_id;
  if member_name is null or member_name like '%@%' then member_name := 'Member'; end if;
  new.author_name := left(member_name, 100);
  return new;
end $$;

drop trigger if exists set_chat_author_name on public.auction_messages;
create trigger set_chat_author_name before insert on public.auction_messages
  for each row execute function public.set_chat_author_name();

update public.auction_messages set author_name = 'Member' where author_name like '%@%';

-- Did the caller join this auction?
create or replace function public.is_auction_participant(_auction_id uuid)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.auctions a
     where a.id = _auction_id and auth.uid()::text = any (a.subscriber_ids));
$$;
revoke all on function public.is_auction_participant(uuid) from public, anon;
grant execute on function public.is_auction_participant(uuid) to authenticated, service_role;

drop policy if exists "auction messages insert own" on public.auction_messages;
create policy "auction messages insert own" on public.auction_messages
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and char_length(body) between 1 and 500
    and public.is_auction_participant(auction_id)
    and exists (
      select 1 from public.auctions a
       where a.id = auction_messages.auction_id
         and a.status <> all (array['ended', 'archived', 'voided', 'voiding'])));

-- 3. Sign-up lengths ----------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  m jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  insert into public.profiles (id, email, full_name, first_name, last_name, country, country_code, phone, whatsapp_country_code, whatsapp_number, marketing_emails)
  values (
    new.id, new.email,
    left(coalesce(m->>'full_name', m->>'name',
      nullif(trim(concat_ws(' ', m->>'first_name', m->>'last_name')), '')), 100),
    left(m->>'first_name', 100), left(m->>'last_name', 100),
    left(m->>'country', 80), left(m->>'country_code', 40),
    left(m->>'phone', 40), left(m->>'whatsapp_country_code', 40),
    left(m->>'whatsapp_number', 40),
    coalesce(m->>'marketing_emails', '') = 'true')
  on conflict (id) do nothing;
  -- Staff roles are granted by an admin only.
  insert into public.user_roles (user_id, role) values (new.id, 'user') on conflict do nothing;
  return new;
end; $$;
