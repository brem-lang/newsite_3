-- Members can read the result of a past round they bid in (their account page
-- shows it as Won / Lost / No winner after the auction is relaunched).
-- Other rounds stay admin-only.

drop policy if exists "Participants read their rounds" on public.auction_rounds;
create policy "Participants read their rounds" on public.auction_rounds
  for select to authenticated
  using (
    exists (
      select 1 from public.bids b
      where b.auction_id = auction_rounds.auction_id
        and b.round = auction_rounds.round
        and b.user_id = auth.uid()
    )
  );
