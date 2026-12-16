# Email builder (plan)

Status: **phases 1 and 3 built** (2026-12-16), not deployed. Phase 3's SQL and
sending job were tested on a local Postgres with a fake mail server; a real email
is still to be tried on the server. Phase 2 not started (phase 3 doesn't need it).

Goal: an admin page where staff lay out emails from blocks, preview them, and
use them for (a) verification and other account emails, and (b) announcements
such as discounts and new auctions.

## Where things stand

| Piece | Today |
|---|---|
| Account emails (sign-up code, password reset, invite, ...) | Sent by Supabase Auth (GoTrue) from 6 static files in `public/email-templates/`. Changing one means editing HTML and redeploying the site |
| App emails (winner, refund, delivery) | `supabase/functions/api/mailer.ts`: plain text in one fixed layout |
| Admin → Templates | Saves rows to `templates`, but nothing reads them |
| Admin → Broadcast, email channel | Plain text only. The browser sends one request per member, so closing the tab stops it halfway. Each email is also logged twice (`emailUser()` on the server, `sendEmail()` in `src/lib/messaging.js`) |
| Unsubscribe / marketing consent | Does not exist |
| Coupons | Admin can create codes, but no member screen or server action redeems them |

## The page

Replace the unused Admin → Templates panel with **Emails** (same section id,
`templates`, so links and permissions keep working).

**List:** two tabs, *Account emails* (the 6 fixed ones, can't be added or
deleted) and *Announcements* (new, duplicate, delete). Full-height table, `h-9`
controls, like the other panels.

**Editor**, three panes:

1. **Components:** drag into the email, or click to add.
2. **Email:** the real HTML at its real width (desktop / phone), scaled to fit.
   Drag a block above, below or beside another; beside makes columns (up to 3,
   width adjustable, stacked on phones). Free x/y placement isn't offered
   because Gmail and Outlook ignore it. Undo / redo.
3. **Settings:** the selected block's fields; with none selected, the subject,
   inbox preview text and colours.

Actions: Save draft, Send test to me, Publish (account) or Send (announcement).

**Blocks:** heading, text (bold, italic, link), image, button, divider, spacer,
auction card (pick an auction; photo, price and end time are filled in when it
sends), discount banner, and code box / confirm button (account emails only).
Header and footer are fixed so every email keeps the brand.

**Personal fields:** first name, full name, email, inserted from a menu, each
with a fallback ("Hi there").

Starter designs: Discount, New auction, General news.

Drag and drop uses the browser's own, with up / down buttons for phones and
keyboards. No new packages.

## How it works

**One renderer.** `supabase/functions/api/emailRender.ts` turns blocks into
table-based HTML plus a plain-text version. The editor preview and the server
both import it, so the preview matches what is sent. It escapes all text and
allows only `https:` links.

**Account emails.** Publish renders the design and uploads it to a public-read,
server-write storage bucket `email-templates`. The `GOTRUE_MAILER_TEMPLATES_*`
settings then point at that bucket instead of the website.

- GoTrue fills in `{{ .Token }}`, `{{ .ConfirmationURL }}` and so on. The
  renderer writes those tags; any `{{` typed by staff is escaped.
- Publish is refused if the code or link block the email needs is missing.
  Without it members can't verify.
- Each publish keeps the last version, for one-click restore. The bucket is
  first filled with the 6 current files, so nothing changes until a publish.
- Subjects of account emails stay in the server settings: GoTrue only reads
  them from there. The editor shows them read-only. Making them editable would
  need GoTrue's Send Email hook, where a fault in our function would block
  sign-ups, so it isn't recommended now.

**Announcements.** Send creates a campaign and one row per recipient. A
once-a-minute job (same pattern as the auction tick) sends them in small
batches, so the admin can close the page. Progress shows sent / failed /
waiting, with Cancel. Send now or schedule for later.

- **Sending limit:** the README suggests 500 emails per hour for the domain, and
  sign-up codes share that limit. Campaigns default to 5 per minute (300 per
  hour), leaving room for codes. 1,000 members take about 3 h 20 min.
- **Audience:** all members, winners, or members of one auction, worked out on
  the server. Only identity-verified members who are subscribed; leaves out
  staff, test accounts, paused and unconfirmed members. Checked again for each
  email just before it is sent.
- **Mail server down:** the campaign waits and continues by itself.
- **No duplicates:** one row per member per campaign; a row is claimed before
  sending, and a row interrupted mid-send is marked failed, not retried.
- The campaign stores a copy of the design, so later edits don't change it.

**Unsubscribe.** Every announcement has a footer link to a public
`/unsubscribe` page (works signed out) and the `List-Unsubscribe` headers that
Gmail and Yahoo look for. Members also get a switch in Account. Account, winner
and payment emails ignore this setting.

## Database

Phase 1 is `20261222000000_email_builder.sql` (`email_templates` only). Phases 2
and 3 each add their own migration.

(Phase 3: `20261223000000_email_campaigns.sql`.)

- `email_templates`: kind (`account` / `announcement`), key, name, subject,
  preview text, blocks (jsonb). Phase 2 adds the published and previous copies.
- `email_campaigns`: design copy, audience, status, scheduled time, counts.
- `email_campaign_recipients`: campaign, member, email, status, error; unique
  per campaign and member.
- `profiles.marketing_emails` and a private unsubscribe token per member (in a
  table only the server can read).
- The storage bucket and the `email-tick` cron job.

The old `templates` table is left alone.

Permissions: announcements need `messaging.send`; editing or publishing account
emails needs `system.manage`. Enforced in the database and in the `api` actions,
not only in the menu.

## Phases

1. **Builder.** Migration, renderer, list, editor, preview, test send.
   *Done when:* a design saves, reopens the same, and a test email matches the
   preview in Gmail (web and phone) and Outlook.
2. **Account emails.** Bucket, publish / restore, required-block check, GoTrue
   settings. *Done when:* a real sign-up receives the edited design and its code
   works, and restore brings the old one back.
3. **Announcements.** Campaigns, queue, unsubscribe, Account switch. Broadcast
   keeps in-app and WhatsApp; its email option opens the builder instead.
   *Done when:* a campaign finishes with the tab closed, nobody gets it twice,
   and an unsubscribed member is skipped.
4. **Later, optional.** Winner, payment and delivery emails in the builder.

## Check before starting

- Email must already work on the server (README, "Email (cPanel SMTP)"),
  including valid SPF and DKIM. The notes don't confirm this was deployed.
- Which GoTrue version runs there, how long it caches templates, and what it
  sends if it can't load one. The stock fallback has no 6-digit code.
- That the auth container can reach the bucket at
  `http://kong:8000/storage/v1/object/public/email-templates/...`.
- Images: Outlook desktop doesn't show WebP or AVIF, which the image library
  accepts. Email images should be JPG or PNG; the picker will warn, and auction
  cards need a JPG copy or a fallback.

Deploy order for phase 1: migration → `api` function → front end.

Deploy order for phase 3 (after phase 1): migration → `api` function → front end.
No new server settings are required; see "Announcements" in `supabase/README.md`.

Deploy order for phase 2: migration → `api` function → front end → fill the bucket → GoTrue
settings → restart `auth`.

## Decisions made (2026-12-16)

0. **Announcements go to identity-verified members only**, like Broadcast, on top
   of the opt-in below.

1. **Announcements go to members who opt in.** An unticked "Send me offers and
   news" box at sign-up, plus a switch in Account. Existing members start off.
2. **Discounts are announcements only.** Banners that describe an offer and link
   to an auction. No coupon codes in emails.
