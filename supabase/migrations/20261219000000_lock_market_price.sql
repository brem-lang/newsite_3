-- Lock the market price while a round is live (14 Dec 2026).
--
-- The selling price (target_price) is already locked by guard_auction_writes.
-- The market price is display only, but it is shown right next to the selling
-- price, so it now freezes with it. Like the other live locks, this only
-- limits browser sessions (anon / authenticated); the service role is exempt.
-- Run after 20261218000000_fulfilment_address_state.sql.

create or replace function public.guard_open_numbers_live()
returns trigger
language plpgsql
as $$
declare
  claims text := nullif(current_setting('request.jwt.claims', true), '');
  caller text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    case when claims is null then null else claims::jsonb ->> 'role' end
  );
begin
  if caller is null or caller not in ('anon', 'authenticated') then
    return new;
  end if;
  if old.status = 'live' and (
       new.max_extra_numbers is distinct from old.max_extra_numbers
    or new.market_price is distinct from old.market_price
  ) then
    raise exception 'Prices, fees and number limits cannot change while the auction is live.';
  end if;
  return new;
end;
$$;
