-- UNDO for migrations/20270102000000_auctions_hide_private_columns.sql.
-- Signed-in users can read the whole auctions table again, as before. Takes
-- effect at once. The new front end works with or without step 2, and the views
-- from step 1 can stay.
grant select on public.auctions to authenticated;
notify pgrst, 'reload schema';
