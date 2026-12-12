-- Shipping details after a win now carry the state / region, like the
-- member's account address.
alter table public.fulfilments add column if not exists address_state text;
