-- Payment gateway keys and API keys: nobody can read them from the browser (F-2).
--
-- Run this LAST: first update the api function (setPaymentCredential,
-- paymentCredentialStatus), then the front end. An admin tab still open on the
-- old version can't save gateway keys until it is reloaded.
--
-- Super admins save gateway keys through the api function, which never sends a
-- secret back. It uses the service role, so card top-ups keep working.
-- Safe to run more than once.
--
-- AFTERWARDS: replace any live Stripe secret key. Staff could read the old one.

begin;

-- 1. Payment gateway keys ---------------------------------------------------
drop policy if exists "payment_method_credentials admin all" on public.payment_method_credentials;
alter table public.payment_method_credentials enable row level security;
revoke all on public.payment_method_credentials from public, anon, authenticated;
grant all on public.payment_method_credentials to service_role;

-- Deleting a payment method deletes its keys (the browser used to do this).
create or replace function public.delete_payment_method_credentials()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  delete from public.payment_method_credentials where payment_method_id = old.id;
  return old;
end $$;
revoke all on function public.delete_payment_method_credentials() from public, anon, authenticated;

drop trigger if exists delete_payment_method_credentials on public.payment_methods;
create trigger delete_payment_method_credentials after delete on public.payment_methods
  for each row execute function public.delete_payment_method_credentials();

-- Keys left behind by payment methods that no longer exist.
delete from public.payment_method_credentials c
 where not exists (select 1 from public.payment_methods m where m.id = c.payment_method_id);

-- 2. API keys ---------------------------------------------------------------
-- Nothing uses this table and its admin page is hidden.
drop policy if exists "api_keys admin all" on public.api_keys;
alter table public.api_keys enable row level security;
revoke all on public.api_keys from public, anon, authenticated;
grant all on public.api_keys to service_role;

commit;

-- Check: every value must be false.
select t as table_name,
       has_table_privilege('authenticated', 'public.' || t, 'select') as members_can_read,
       has_table_privilege('authenticated', 'public.' || t, 'update') as members_can_write,
       has_table_privilege('anon', 'public.' || t, 'select') as visitors_can_read
  from unnest(array['payment_method_credentials', 'api_keys']) t;
