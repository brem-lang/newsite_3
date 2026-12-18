-- Staff are added manually by a super admin, with a password and no email
-- verification (STAFF-ADD-PLAN.md). Until a staff member replaces a password
-- someone else set, they hold no staff rights at all: the only thing they can
-- do is set their own password (api action changeOwnPassword).

-- 1. The flag ----------------------------------------------------------------
alter table public.profiles add column if not exists must_change_password boolean not null default false;

-- Only the api function (service role) sets or clears it. A browser session,
-- even the staff member's own, can't.
create or replace function public.protect_must_change_password()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    new.must_change_password := false;
  else
    new.must_change_password := old.must_change_password;
  end if;
  return new;
end $$;
drop trigger if exists protect_must_change_password on public.profiles;
create trigger protect_must_change_password before insert or update on public.profiles
  for each row execute function public.protect_must_change_password();

-- 2. No staff rights while a password change is due ---------------------------
-- has_role is behind every staff check (has_admin_capability, staff_can, row
-- policies, storage policies), so this one change covers them all.
create or replace function public.has_role(_user_id uuid, _role app_role)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
     and (_role <> 'admin' or not exists (
       select 1 from public.profiles where id = _user_id and (paused or must_change_password)))
$$;

-- 3. Staff sign-in tells the admin app a password change is due ---------------
create or replace function public.my_staff_access()
returns jsonb language sql stable security definer set search_path = public as $$
  select case
    when public.has_role(auth.uid(), 'admin') then
      jsonb_build_object(
        'is_admin', true,
        'is_super', coalesce(p.is_super, false),
        'staff_role', coalesce(p.staff_role, case when p.is_super then 'super_admin' else 'admin' end),
        'capabilities', to_jsonb(public.my_admin_capabilities_for(auth.uid())),
        'must_change_password', false)
    when coalesce(p.must_change_password, false) and not coalesce(p.paused, false)
         and exists (select 1 from public.user_roles r where r.user_id = auth.uid() and r.role = 'admin') then
      jsonb_build_object(
        'is_admin', true,
        'is_super', false,
        'staff_role', p.staff_role,
        'capabilities', '[]'::jsonb,
        'must_change_password', true)
    else jsonb_build_object('is_admin', false, 'is_super', false, 'staff_role', null, 'capabilities', '[]'::jsonb)
  end
  from (select 1) one left join public.profiles p on p.id = auth.uid()
$$;
revoke all on function public.my_staff_access() from public, anon;
grant execute on function public.my_staff_access() to authenticated;
