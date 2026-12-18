-- Staff image uploads failed with "new row violates row-level security policy".
-- 20261222000000_email_builder made the insert policy call has_admin_capability(),
-- which signed-in users may not execute. staff_can() makes the same check for the
-- caller and is granted to authenticated.
alter policy "auction images staff insert" on storage.objects
  with check (bucket_id = 'auction-images'
    and (public.can_manage_media(auth.uid()) or public.staff_can('messaging.send')));
