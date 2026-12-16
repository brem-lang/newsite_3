-- Email builder, phase 1 (EMAIL-BUILDER-PLAN.md): saved email designs.
-- A design is a list of blocks; supabase/functions/api/emailRender.ts turns it
-- into HTML. Nothing here changes which emails are sent: account emails still
-- come from public/email-templates/ until publishing is added in phase 2.

create table if not exists public.email_templates (
  id uuid primary key default gen_random_uuid(),
  -- account = the fixed Supabase Auth emails (one row per key);
  -- announcement = designs made by staff.
  kind text not null default 'announcement' check (kind in ('account', 'announcement')),
  key text unique check (key in ('confirmation', 'magic_link', 'recovery', 'invite', 'email_change', 'reauthentication')),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  subject text not null default '' check (char_length(subject) <= 200),
  preview_text text not null default '' check (char_length(preview_text) <= 300),
  blocks jsonb not null default '[]'::jsonb
    check (jsonb_typeof(blocks) = 'array' and octet_length(blocks::text) <= 100000),
  settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object' and octet_length(settings::text) <= 2000),
  created_by uuid default auth.uid(),
  created_date timestamptz not null default now(),
  updated_date timestamptz not null default now(),
  constraint email_templates_account_key check ((kind = 'account') = (key is not null))
);

drop trigger if exists touch_email_templates on public.email_templates;
create trigger touch_email_templates before update on public.email_templates
  for each row execute function public.touch_updated_date();

-- Announcements: messaging.send. Account emails: also system.manage, and they
-- can't be added or deleted. kind and key can't be changed after creation
-- (no column grant).
alter table public.email_templates enable row level security;
revoke all on public.email_templates from anon, authenticated;
grant select, delete on public.email_templates to authenticated;
grant insert (kind, name, subject, preview_text, blocks, settings) on public.email_templates to authenticated;
grant update (name, subject, preview_text, blocks, settings) on public.email_templates to authenticated;
grant all on public.email_templates to service_role;

drop policy if exists "email_templates staff read" on public.email_templates;
create policy "email_templates staff read" on public.email_templates for select to authenticated
  using ((select public.staff_can('messaging.send')));
drop policy if exists "email_templates staff insert" on public.email_templates;
create policy "email_templates staff insert" on public.email_templates for insert to authenticated
  with check (kind = 'announcement' and (select public.staff_can('messaging.send')));
drop policy if exists "email_templates staff update" on public.email_templates;
create policy "email_templates staff update" on public.email_templates for update to authenticated
  using ((select public.staff_can('messaging.send')) and (kind = 'announcement' or (select public.staff_can('system.manage'))))
  with check ((select public.staff_can('messaging.send')) and (kind = 'announcement' or (select public.staff_can('system.manage'))));
drop policy if exists "email_templates staff delete" on public.email_templates;
create policy "email_templates staff delete" on public.email_templates for delete to authenticated
  using (kind = 'announcement' and (select public.staff_can('messaging.send')));

-- Staff who write announcements may upload images (not replace or delete them).
alter policy "auction images staff insert" on storage.objects
  with check (bucket_id = 'auction-images'
    and (public.can_manage_media(auth.uid()) or public.has_admin_capability(auth.uid(), 'messaging.send')));

-- The six account emails, same wording as public/email-templates/*.html.
insert into public.email_templates (kind, key, name, subject, preview_text, blocks) values
('account', 'confirmation', 'Sign-up code', 'Your BidKita verification code', 'Enter your code to finish creating your account. It expires in 10 minutes.', $j$[
  {"id":"b1","type":"heading","text":"Verify your email","align":"left"},
  {"id":"b2","type":"text","align":"left","text":"Hi {{first_name|there}},\nWelcome to BidKita! Enter this code on the sign-up page to finish creating your account."},
  {"id":"b3","type":"code"},
  {"id":"b4","type":"text","align":"left","text":"This code expires in **10 minutes**. Never share it with anyone, including BidKita staff.\n\nIf you didn't sign up for BidKita, you can safely ignore this email."}
]$j$),
('account', 'magic_link', 'Sign-in code', 'Your BidKita sign-in code', 'Use your code to sign in to BidKita.', $j$[
  {"id":"b1","type":"heading","text":"Sign in to BidKita","align":"left"},
  {"id":"b2","type":"text","align":"left","text":"Hi {{first_name|there}},\nUse this code to sign in, or click the button below."},
  {"id":"b3","type":"code"},
  {"id":"b4","type":"confirm","label":"Sign in"},
  {"id":"b5","type":"text","align":"left","text":"This code expires in **10 minutes**. Never share it with anyone.\n\nIf you didn't try to sign in, you can ignore this email."}
]$j$),
('account', 'recovery', 'Password reset', 'Reset your BidKita password', 'Reset your BidKita password. The link expires in 1 hour.', $j$[
  {"id":"b1","type":"heading","text":"Reset your password","align":"left"},
  {"id":"b2","type":"text","align":"left","text":"Hi {{first_name|there}},\nWe received a request to reset the password for your BidKita account. Click the button below to choose a new one."},
  {"id":"b3","type":"confirm","label":"Reset password"},
  {"id":"b4","type":"text","align":"left","text":"This link expires in **1 hour** and can only be used once.\n\nIf you didn't ask to reset your password, ignore this email. Your password won't change."}
]$j$),
('account', 'invite', 'Staff invitation', 'You''ve been invited to BidKita', 'You''ve been invited to join the BidKita team.', $j$[
  {"id":"b1","type":"heading","text":"You're invited to BidKita","align":"left"},
  {"id":"b2","type":"text","align":"left","text":"Hi {{first_name|there}},\nYou've been invited to join the BidKita team. Click the button below to accept the invitation and set your password."},
  {"id":"b3","type":"confirm","label":"Accept invitation"},
  {"id":"b4","type":"text","align":"left","text":"The link works for 10 minutes. If it has expired, use [Forgot password](/forgot-password) with this email address to set your password.\n\nIf you weren't expecting this invitation, you can ignore this email."}
]$j$),
('account', 'email_change', 'Email change', 'Confirm your new BidKita email', 'Confirm the new email address for your BidKita account.', $j$[
  {"id":"b1","type":"heading","text":"Confirm your new email","align":"left"},
  {"id":"b2","type":"text","align":"left","text":"Hi {{first_name|there}},\nYou asked to change the email on your BidKita account from {{email}} to **{{new_email}}**. Confirm the change with the button below."},
  {"id":"b3","type":"confirm","label":"Confirm new email"},
  {"id":"b4","type":"text","align":"left","text":"If you didn't ask for this change, ignore this email and consider changing your password."}
]$j$),
('account', 'reauthentication', 'Security code', 'Your BidKita confirmation code', 'Enter your code to confirm a change to your account.', $j$[
  {"id":"b1","type":"heading","text":"Confirm it's you","align":"left"},
  {"id":"b2","type":"text","align":"left","text":"Hi {{first_name|there}},\nEnter this code to confirm a sensitive change to your BidKita account."},
  {"id":"b3","type":"code"},
  {"id":"b4","type":"text","align":"left","text":"This code expires in **10 minutes**. Never share it with anyone, including BidKita staff.\n\nIf you didn't request this, change your password right away."}
]$j$)
on conflict (key) do nothing;
