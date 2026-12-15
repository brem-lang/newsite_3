-- One phone number per account.
--
-- Numbers are compared by phone_key: digits only, without the leading zero(s)
-- after the country code, so "+63 0917 ..." and "+63 917-..." are the same
-- number. Accounts without a phone number are allowed.
--
-- Accounts that already share a number must be resolved first, or the unique
-- index below fails.
--
-- Enable the sign-up check on the auth container, then restart it:
--   GOTRUE_HOOK_BEFORE_USER_CREATED_ENABLED=true
--   GOTRUE_HOOK_BEFORE_USER_CREATED_URI=pg-functions://postgres/public/hook_before_user_created

create or replace function public.phone_key(_phone text)
returns text language sql immutable parallel safe set search_path = '' as $$
  select nullif(
    pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(pg_catalog.btrim(_phone), '^(\+\d{1,4})[\s()-]+0+', '\1'),
      '\D', '', 'g'),
    '')
$$;

create unique index if not exists profiles_phone_key_uniq
  on public.profiles (public.phone_key(phone));

-- Sign-up: refuse a taken number with a readable message. The unique index is
-- what guarantees the rule if two sign-ups arrive at the same moment.
create or replace function public.hook_before_user_created(event jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  k text := public.phone_key(event->'user'->'user_metadata'->>'phone');
  mail text := lower(coalesce(event->'user'->>'email', ''));
begin
  if k is not null and exists (
    select 1 from public.profiles p
     where public.phone_key(p.phone) = k and lower(coalesce(p.email, '')) <> mail
  ) then
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 409,
      'message', 'This phone number is already used by another account.'));
  end if;
  return '{}'::jsonb;
end $$;

revoke all on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;

-- Same as before, except that a profile whose number is already taken is
-- created without a phone instead of failing the whole backfill.
create or replace function public.backfill_missing_profiles()
returns integer language plpgsql security definer set search_path to 'public' as $$
declare inserted integer;
begin
  insert into public.profiles (id, email, full_name, first_name, last_name, country, country_code, phone, whatsapp_country_code, whatsapp_number, created_date)
  select m.id, m.email, m.full_name, m.first_name, m.last_name, m.country, m.country_code,
    case when m.rn = 1 and not exists (
      select 1 from public.profiles p where public.phone_key(p.phone) = public.phone_key(m.phone)
    ) then m.phone end,
    m.whatsapp_country_code, m.whatsapp_number, m.created_at
  from (
    select u.id, u.email,
      coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name',
        nullif(trim(concat_ws(' ', u.raw_user_meta_data->>'first_name', u.raw_user_meta_data->>'last_name')), '')) as full_name,
      u.raw_user_meta_data->>'first_name' as first_name, u.raw_user_meta_data->>'last_name' as last_name,
      u.raw_user_meta_data->>'country' as country, u.raw_user_meta_data->>'country_code' as country_code,
      coalesce(u.phone, u.raw_user_meta_data->>'phone') as phone,
      u.raw_user_meta_data->>'whatsapp_country_code' as whatsapp_country_code,
      u.raw_user_meta_data->>'whatsapp_number' as whatsapp_number, u.created_at,
      row_number() over (
        partition by public.phone_key(coalesce(u.phone, u.raw_user_meta_data->>'phone'))
        order by u.created_at, u.id) as rn
    from auth.users u
    where not exists (select 1 from public.profiles p where p.id = u.id)
  ) m
  on conflict (id) do nothing;
  get diagnostics inserted = row_count;

  insert into public.user_roles (user_id, role)
  select u.id, 'user' from auth.users u
  where not exists (select 1 from public.user_roles r where r.user_id = u.id)
  on conflict do nothing;
  return inserted;
end; $$;

revoke all on function public.backfill_missing_profiles() from public, anon, authenticated;
grant execute on function public.backfill_missing_profiles() to service_role;
