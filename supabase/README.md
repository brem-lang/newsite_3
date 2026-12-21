# Database

Self-hosted Supabase (`/opt/mazady-supabase/docker` on the server), served
through the site's own origin: Apache proxies `/auth/v1/`, `/rest/v1/` and
`/storage/v1/` to it.

`migrations/` rebuilds the schema on an empty instance, applied in filename
order. The 2026-08/09 files are the original schema; `20261114000000_self_hosted_setup.sql`
adapts it (safe sign-up roles, staff access check, image bucket, no demo data).

Grant staff access to an account (run as postgres):

    insert into public.user_roles (user_id, role) select id, 'admin' from auth.users where email = '...';
    update public.profiles set is_super = true, staff_role = 'super_admin' where email = '...';  -- optional

## Server actions

`functions/api/` is one Edge Function that runs every server action
(`POST /functions/v1/api` with `{ name, payload }`): joining, bidding, wallet
top-ups, refunds, closing auctions, winner payments and user management.
Deploy it by copying the folder to the instance:

    rm -rf /opt/mazady-supabase/docker/volumes/functions/api
    cp -r supabase/functions/api /opt/mazady-supabase/docker/volumes/functions/api

`pg_cron` calls it every minute (`auctionTick`) to start, end and settle
auctions; see `migrations/20261114010000_server_actions_setup.sql`.
Apache also proxies `/functions/v1/` and `/realtime/v1/` (WebSocket).

## Email (cPanel SMTP)

All email goes out through the cPanel mailbox `no-reply@bidkita.ph`:

- **Auth emails** (sign-up OTP, password reset, invites, email change) are sent
  by GoTrue using the templates in `public/email-templates/` (served by the site).
- **App emails** (winner, payment, refund, verification, delivery, admin
  messages) are sent by the `api` function through `functions/api/mailer.ts`.
  Without `SMTP_HOST` they are only logged (`notifications.status = 'pending'`).

### 1. cPanel / WHM (once)

- cPanel → Email Accounts → create `no-reply@bidkita.ph`.
- cPanel → Email Deliverability → SPF and DKIM must be "Valid" (Repair if not).
- DNS: TXT `_dmarc.bidkita.ph` = `v=DMARC1; p=none; rua=mailto:admin@bidkita.ph`.
- WHM → Tweak Settings → "Max hourly emails per domain": raise to e.g. 500
  (admin broadcasts send one email per member).
- WHM → SMTP Restrictions: keep enabled; it doesn't affect authenticated SMTP
  on 465/587. If a firewall (CSF) is used, allow the docker bridge
  (172.16.0.0/12) to reach ports 465/587.

### 2. `/opt/mazady-supabase/docker/.env`

    SITE_URL=https://bidkita.ph
    ENABLE_EMAIL_SIGNUP=true
    ENABLE_EMAIL_AUTOCONFIRM=false
    SMTP_HOST=mail.bidkita.ph          # not localhost: that is the container itself
    SMTP_PORT=465
    SMTP_USER=no-reply@bidkita.ph
    SMTP_PASS=<mailbox password>
    SMTP_ADMIN_EMAIL=no-reply@bidkita.ph
    SMTP_SENDER_NAME=BidKita

### 3. `docker-compose.yml`

Add to the `auth` service `environment:` (the SMTP_* mapping is already there
in the stock compose file):

    GOTRUE_MAILER_OTP_LENGTH: 6
    GOTRUE_MAILER_OTP_EXP: 600
    GOTRUE_RATE_LIMIT_EMAIL_SENT: 100
    GOTRUE_URI_ALLOW_LIST: https://bidkita.ph/**
    GOTRUE_MAILER_TEMPLATES_CONFIRMATION: https://bidkita.ph/email-templates/confirmation.html
    GOTRUE_MAILER_TEMPLATES_RECOVERY: https://bidkita.ph/email-templates/recovery.html
    GOTRUE_MAILER_TEMPLATES_INVITE: https://bidkita.ph/email-templates/invite.html
    GOTRUE_MAILER_TEMPLATES_MAGIC_LINK: https://bidkita.ph/email-templates/magic_link.html
    GOTRUE_MAILER_TEMPLATES_EMAIL_CHANGE: https://bidkita.ph/email-templates/email_change.html
    GOTRUE_MAILER_TEMPLATES_REAUTHENTICATION: https://bidkita.ph/email-templates/reauthentication.html
    GOTRUE_MAILER_SUBJECTS_CONFIRMATION: "Your BidKita verification code"
    GOTRUE_MAILER_SUBJECTS_RECOVERY: "Reset your BidKita password"
    GOTRUE_MAILER_SUBJECTS_INVITE: "You've been invited to BidKita"
    GOTRUE_MAILER_SUBJECTS_MAGIC_LINK: "Your BidKita sign-in code"
    GOTRUE_MAILER_SUBJECTS_EMAIL_CHANGE: "Confirm your new BidKita email"
    GOTRUE_MAILER_SUBJECTS_REAUTHENTICATION: "Your BidKita confirmation code"

Add to the `functions` service `environment:`:

    SITE_URL: ${SITE_URL}
    SMTP_HOST: ${SMTP_HOST}
    SMTP_PORT: ${SMTP_PORT}
    SMTP_USER: ${SMTP_USER}
    SMTP_PASS: ${SMTP_PASS}
    SMTP_FROM: ${SMTP_ADMIN_EMAIL}
    SMTP_SENDER_NAME: ${SMTP_SENDER_NAME}

### Telegram alerts for top-ups

Top-up requests, approvals and rejections are posted to the payments team's private
channel (`functions/api/telegram.ts`, `TELEGRAM-TOPUP-ALERTS-PLAN.md`). Add to the
`functions` service `environment:` and put the values in `.env` (never in git):

    TELEGRAM_BOT_TOKEN: ${TELEGRAM_BOT_TOKEN:-}
    TELEGRAM_CHAT_ID: ${TELEGRAM_CHAT_ID:-}

The bot must be a channel admin with **Post messages** only. The channel ID starts with
`-100`. Run `migrations/20261228000000_telegram_alerts.sql` before updating the function,
then `docker compose up -d --no-deps functions`. Without these values alerts are skipped.
Failed alerts wait in `telegram_outbox` and are retried every minute for up to 24 hours.
Status, switches and a test button: Admin → System.

### Payment gateway keys

Only super admins can save them (Admin → Payment methods), and nobody can read them
back: the screen shows "set" and the last 4 characters. Deploy in this order: the `api`
function, the front end, then `migrations/20261231000000_payment_secrets_write_only.sql`.
Then create a new Stripe secret key, save it, and revoke the old one, because staff
could read it before.

### Who can read auctions

Private columns of `auctions` (costs, participant ids, winner and leader ids, internal
limits) can't be read by members. The site reads views: `auctions_public` (signed out),
`auctions_member` (signed in) and `auctions_staff` (admin). Deploy in this order:

1. `migrations/20270101000000_auction_views.sql`. Nothing changes for the current site.
2. The new front end.
3. At a quiet time, after a backup: `migrations/20270102000000_auctions_hide_private_columns.sql`.
   To undo it at once: `rollback/auctions_hide_private_columns_undo.sql`.

A new column on `auctions` must be added to the views, and granted if members may see it
(see the note in step 1's file).

### Member verification

Confirming the email address verifies a member, so they can join and bid at
once (`migrations/20261224000000_auto_verify_on_email_confirm.sql`). Read the
note at the top of that file before running it: it also verifies members who
are already waiting. Keep `ENABLE_EMAIL_AUTOCONFIRM=false`, and make sure the
codes arrive: without them nobody new can join. Staff can still verify or
reject members in Admin → Verification.

### Maintenance mode

Switched in Admin → System or Settings (`site_settings.maintenance_mode`).
While it is on, the `api` function refuses joins and bids, and starts or ends
no auction by itself. Switching it off moves each live auction's end time
forward by the length of the pause
(`migrations/20261225000000_maintenance_pauses_auctions.sql`). Run that
migration before updating the function; without it, auctions whose time ran out
during maintenance end as soon as it is switched off.

### Announcements

Staff send announcements from Admin → Emails. `pg_cron` runs `email-tick` every
minute; while something is waiting it calls the `api` function (`emailTick`),
which sends the next few emails. See `migrations/20261223000000_email_campaigns.sql`.

- Speed: 5 emails a minute over all campaigns. To change it, add
  `EMAIL_CAMPAIGN_PER_MINUTE` to the `functions` service. Sign-up codes share the
  domain's hourly limit, so keep 60 × this well below it.
- Unsubscribe links use `SITE_URL`: `/unsubscribe` on the site, and
  `/functions/v1/api?unsubscribe=…` for the button in Gmail and Yahoo.
- Errors per email: `select email, error from email_campaign_recipients where status = 'failed'`.

### 4. Apply and test

Deploy the front end first (so the templates are online), then the function
folder, then:

    cd /opt/mazady-supabase/docker && docker compose up -d auth functions
    docker compose exec auth wget -qO- https://bidkita.ph/email-templates/confirmation.html | head -3
    docker compose logs -f auth functions     # while registering a test account

If the template fetch fails, GoTrue silently falls back to its default email,
which has **no OTP code**. GoTrue caches templates for a few minutes, so
template edits take a moment to show. A TLS/certificate error means
`SMTP_HOST` doesn't match the mail certificate: use the name AutoSSL covers
(`mail.bidkita.ph`) or the server hostname. Check spam scoring at
mail-tester.com (aim for 9+/10).
