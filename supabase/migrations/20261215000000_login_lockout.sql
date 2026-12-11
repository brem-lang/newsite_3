-- Account lockout after repeated wrong passwords (test report 03, 4.8).
--
-- GoTrue calls public.hook_password_verification_attempt on every password
-- sign-in, with the user id and whether the password was right. After 5 wrong
-- passwords within 15 minutes the account is locked for 15 minutes: every
-- password sign-in is refused, even with the right password. A successful
-- sign-in clears the counter; a password change (reset link or account page)
-- clears the lock.
--
-- Enable on the auth container, then restart it:
--   GOTRUE_HOOK_PASSWORD_VERIFICATION_ATTEMPT_ENABLED=true
--   GOTRUE_HOOK_PASSWORD_VERIFICATION_ATTEMPT_URI=pg-functions://postgres/public/hook_password_verification_attempt

create table if not exists public.login_lockouts (
  user_id uuid primary key,
  failed_count int not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz
);
-- RLS on with no policies: browsers can't read or write it.
alter table public.login_lockouts enable row level security;
revoke all on public.login_lockouts from public, anon, authenticated;

create or replace function public.hook_password_verification_attempt(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_failures constant int := 5;
  fail_window constant interval := interval '15 minutes';
  lock_for constant interval := interval '15 minutes';
  uid uuid := (event->>'user_id')::uuid;
  valid boolean := coalesce((event->>'valid')::boolean, false);
  r public.login_lockouts%rowtype;
  mins int;
begin
  if uid is null then
    return jsonb_build_object('decision', 'continue');
  end if;

  select * into r from public.login_lockouts where user_id = uid for update;

  if found and r.locked_until is not null and r.locked_until > now() then
    mins := greatest(1, ceil(extract(epoch from (r.locked_until - now())) / 60)::int);
    return jsonb_build_object(
      'decision', 'reject',
      'message', format('Too many attempts. Try again in %s minute%s or reset your password.',
                        mins, case when mins = 1 then '' else 's' end),
      'should_logout_user', false);
  end if;

  if valid then
    delete from public.login_lockouts where user_id = uid;
    return jsonb_build_object('decision', 'continue');
  end if;

  -- Wrong password: count it inside the current window.
  if not found or r.window_started_at < now() - fail_window then
    insert into public.login_lockouts (user_id, failed_count, window_started_at, locked_until)
    values (uid, 1, now(), null)
    on conflict (user_id) do update
      set failed_count = 1, window_started_at = now(), locked_until = null;
  else
    update public.login_lockouts
       set failed_count = failed_count + 1,
           locked_until = case when failed_count + 1 >= max_failures then now() + lock_for end
     where user_id = uid;
  end if;

  -- Let GoTrue answer "Invalid login credentials" for this attempt; the lock
  -- applies from the next one.
  return jsonb_build_object('decision', 'continue');
end $$;

revoke all on function public.hook_password_verification_attempt(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_password_verification_attempt(jsonb) to supabase_auth_admin;

-- A new password (reset link or account page) lifts the lock.
create or replace function public.clear_login_lockout()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.encrypted_password is distinct from old.encrypted_password then
    delete from public.login_lockouts where user_id = new.id;
  end if;
  return new;
end $$;
revoke all on function public.clear_login_lockout() from public, anon, authenticated;

drop trigger if exists on_auth_user_password_changed on auth.users;
create trigger on_auth_user_password_changed after update of encrypted_password on auth.users
  for each row execute function public.clear_login_lockout();

-- Staff can lift a lock by hand from the SQL console:
--   delete from public.login_lockouts where user_id = '<user id>';
