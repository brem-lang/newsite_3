-- Members are verified when they confirm their email address. Until now staff
-- approved every new account in Admin → Verification.
--
-- BEFORE RUNNING: part 2 also verifies the members who are already waiting and
-- have a confirmed email. See who they are, and reject anyone you don't want
-- (Admin → Verification) first:
--
--   select p.full_name, p.email, p.phone, p.country, p.created_date
--     from public.profiles p join auth.users u on u.id = p.id
--    where p.verification_status = 'pending' and p.account_type = 'participant'
--      and u.email_confirmed_at is not null
--    order by p.created_date;
--
-- The auth container must have ENABLE_EMAIL_AUTOCONFIRM=false. With auto-confirm
-- on, sign-ups are never asked for a code; those accounts are created already
-- confirmed, so this trigger leaves them pending for staff to review.

-- 1. New confirmations ---------------------------------------------------------
-- Fires once per account, when the address goes from unconfirmed to confirmed:
-- the sign-up code, confirming later at login, or a password reset link.
-- Rejected members stay rejected, and a status staff set later is kept.
create or replace function public.verify_on_email_confirm()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  update public.profiles
     set verification_status = 'verified'
   where id = new.id
     and verification_status = 'pending'
     and account_type = 'participant';
  return new;
end $$;
revoke all on function public.verify_on_email_confirm() from public, anon, authenticated;

drop trigger if exists on_auth_user_email_confirmed on auth.users;
create trigger on_auth_user_email_confirmed
  after update of email_confirmed_at on auth.users
  for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function public.verify_on_email_confirm();

-- 2. Members already waiting -----------------------------------------------------
-- Nobody is emailed about this. Accounts that never got a profile row get one
-- first, so they are included.
select public.backfill_missing_profiles();

update public.profiles p
   set verification_status = 'verified'
  from auth.users u
 where u.id = p.id
   and u.email_confirmed_at is not null
   and p.verification_status = 'pending'
   and p.account_type = 'participant';
