# Telegram alerts for top-ups — plan

Status: built 2026-12-18. Differences from the plan below:
- `telegram_outbox` also stores `transaction_id`, so retries can re-check for test data.
- Retries continue for 24 hours (waits of 2, 4, 8… up to 60 minutes) instead of stopping after 5 attempts.
- `telegram_state` stores the last successful send.
- Duplicates come from the SQL function `topup_duplicates()`, shared with the review dialog (exact match, ignoring case).
- Retries run in the scheduled `auctionTick` job (`index.ts`), not in `finalizeAuctions`, which visitors also trigger.
- Links use `SITE_URL` (bidkita.com).

## Goal

When a member submits a top-up, or staff approve or reject one, post a message to the payments team's **private Telegram channel** within seconds. The alert must never slow down or break the top-up itself.

## Decisions (from the owner)

| # | Question | Decision |
|---|---|---|
| 1 | Which events | **All three**: new top-up to approve, approved/rejected, duplicate warning (see the table below). There is **no** "card top-up received" alert, because nothing is approved automatically; every top-up goes through staff approval. |
| 2 | Member identity | **Full name** (`profiles.full_name`; falls back to email only if the name is empty). |
| 3 | Test-mode top-ups | **Don't send** anything for test data (`wallet_transactions.is_test = true` or the member's `profiles.is_test = true`). |
| 4 | Destination | A **Telegram channel** (private), not a group. One channel for everything. |

## Events

| Event | Trigger point | Message |
|---|---|---|
| New top-up waiting for approval | `topup` manual path, right after the successful insert (`handlers.ts` ~line 1582–1619). Not on idempotent retries that return `already: true`. | 🟡 **New top-up to approve** |
| Top-up approved / rejected | `approveTopup`, after the conditional update succeeds (`updated.length > 0`, ~line 2139) | ✅ **Top-up approved** / ❌ **Top-up rejected** |
| Duplicate screenshot or reference | Same moment as the 🟡 message: same duplicate lookup as `topupProofUrl` (same `proof_sha256` or same `lower(reference)` on another top-up) | ⚠️ line inside the 🟡 message |

## Message formats (Telegram `parse_mode: HTML`)

New top-up:
```
🟡 New top-up to approve
Member: Juan Dela Cruz
Amount: ₱5,000.00 → $89.29
Method: GCash
Reference: 1234 567 890
⚠️ Same reference used on top-up #a1b2c3 (Maria Santos)
⚠️ Same screenshot used on top-up #d4e5f6 (Juan Dela Cruz)
Open: https://bidkita.ph/admin/payments?txn=<transaction id>
```

Approved / rejected:
```
✅ Top-up approved — Juan Dela Cruz, ₱5,000.00 → $89.29
By: Ana Reyes (finance)
Open: https://bidkita.ph/admin/payments?txn=<transaction id>

❌ Top-up rejected — Juan Dela Cruz, ₱5,000.00
By: Ana Reyes
Reason: Payment not found in account
```

Rules:
- Every value that comes from a user (names, reference, reason, notes) is HTML-escaped (`& < >`) and cut to 100 characters. No member-supplied text can add links or formatting.
- Show amounts in the paid currency with the credited USD, formatted the same way the admin approval screen does.
- `disable_web_page_preview: true`.
- **No screenshots** are sent to Telegram. They show bank and account details, so they stay in the private `topup-proofs` bucket and are opened through the admin link.
- No email or phone numbers. Email appears only as a fallback when the member has no full name.
- The "Open" link uses `SITE_URL`. It only works for signed-in staff with `payments.approve`, so a forwarded message exposes nothing.

## Architecture

```
Member/staff action ──► edge function `api`
                           │ 1. writes the transaction (unchanged)
                           │ 2. responds to the browser
                           └─► 3. background: POST https://api.telegram.org/bot<TOKEN>/sendMessage
                                     ├ ok          → done
                                     └ error / 429 → insert into telegram_outbox, retried by the auction tick
```

- **One-way bot.** The server only sends messages. There is no Telegram webhook and no new public endpoint, so the bot can't be commanded from outside.
- **Secrets in env only.** `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` live in the functions service env, next to `SMTP_*`. They are never stored in the database, sent to the front end, written to logs or committed to git. Log errors without the request URL, because the URL contains the token.
- **Never blocks the request.** Use `EdgeRuntime.waitUntil(promise)` when available. Otherwise await the send with a 4 s `AbortController` timeout. Wrap everything in try/catch, so a Telegram failure never changes the API response.
- **Not configured = silent skip**, the same way email works without SMTP.
- **Test data is never sent.** Check `is_test` before building the message, and before resending from the outbox.

## Reliability and limits

- **Outbox** (`telegram_outbox`): a row is written only when a send fails (network error, 5xx, 429). The happy path makes no extra database write.
- **Retry:** at the end of `finalizeAuctions` (the auction tick, next to the existing proof cleanup), with an in-memory throttle of once per 60 s:
  - select up to 15 rows where `next_try_at <= now()`, oldest first;
  - send each; on success delete the row;
  - on failure set `attempts + 1` and `next_try_at = now() + 2^attempts minutes`, or Telegram's `retry_after` when given;
  - drop rows with `attempts >= 5` or older than 24 h.
- **Rate:** Telegram allows about 20 posts a minute in a channel. Spam is already bounded by the existing limits: 3 pending top-ups per member and 10 proof uploads per hour. If the outbox holds more than 15 due rows, send one summary instead ("⚠️ 18 top-up alerts were delayed — check Admin → Payments") and delete them.

## Admin side

Add a "Telegram alerts" card to **Admin → System**, visible only to staff with the `system.manage` capability (the same one that unlocks the System page):

- **Status:** Configured / Not configured, the channel title (from `getChat`), and the last successful send time.
- **Send test message** button, which posts "✅ BidKita test alert".
- **On/off switches** for the three events, stored in `site_settings` (`global` row, new boolean columns, all default `true`).

The token and channel ID are not editable from the admin. They stay in env, so a compromised admin account can't redirect alerts.

Add one front-end addition: open `/admin/payments?txn=<id>` with the review dialog for that top-up already open. Add `validateSearch` with `txn` (a UUID, ignored if invalid) to the `admin_/$section` route, and have `AdminTopupApprovals` open `TopupReview` when the ID is in the pending list. If the top-up isn't pending, open the transaction details dialog instead.

## One-time setup (owner)

1. In Telegram, message **@BotFather** → `/newbot`, choose a name, and copy the **token**.
2. Create a **private channel** (e.g. "BidKita Payments") and invite the payments team.
3. Channel → Administrators → **Add admin** → choose the bot. Give it **Post messages** only and switch everything else off.
4. Get the channel ID:
   - post anything in the channel;
   - open `https://api.telegram.org/bot<TOKEN>/getUpdates`;
   - copy `channel_post.chat.id`. It's a negative number starting with `-100`.
5. Add to the functions service env (same place as `SMTP_*`):
   ```
   TELEGRAM_BOT_TOKEN=123456:ABC...
   TELEGRAM_CHAT_ID=-100xxxxxxxxxx
   ```
6. Restart the functions container, open Admin → System → Telegram alerts, and press **Send test message**.

If the token ever leaks, revoke it in BotFather (`/revoke`), put the new one in env and restart.

## Files

| File | Change |
|---|---|
| `supabase/functions/api/telegram.ts` (new) | `tgConfigured()`; `tgEscape(s)`; `tgSend(text)` (fetch with a 4 s timeout; returns `{ok, retryAfter?}`; never throws; never logs the token); `tgAlert(text)` (send, falling back to the outbox, wrapped in `waitUntil`); `tgRetryOutbox()`; message builders `msgNewTopup(txn, member, dups)` and `msgDecision(txn, member, actor, approved, reason)` |
| `supabase/functions/api/handlers.ts` | In `topup` (manual path), after the insert: when not test data and the event is enabled, look up duplicates and call `tgAlert`. In `approveTopup`, after the update succeeds: when not test data and enabled, call `tgAlert`. Call `tgRetryOutbox()` at the end of `finalizeAuctions`. New admin handlers `telegramStatus` and `telegramTest`, registered in ADMIN_HANDLERS with ACTION_CAPABILITY `system.manage`. |
| `supabase/migrations/20261228000000_telegram_alerts.sql` (new) | `telegram_outbox` (id uuid pk, text text not null, attempts int default 0, next_try_at timestamptz default now(), created_at timestamptz default now()). RLS enabled with no policies, so only the service role can use it. Index on `next_try_at`. `site_settings` columns `tg_alert_new_topup`, `tg_alert_decision`, `tg_alert_duplicates` (boolean not null default true). |
| `src/components/admin/TelegramAlertsCard.jsx` (new) + Admin System page | Status, test button, three switches (h-9 controls, matching the other admin cards) |
| `src/routes/admin_.$section.tsx`, `src/lib/search.ts`, `src/components/admin/AdminTopupApprovals.jsx` | `?txn=` search param that opens that top-up's review |
| `src/lib/i18n.jsx` | Card labels (English) |
| `supabase/README.md` | Env vars and the setup steps above |

**Deploy order:** migration → set env and deploy the edge function → front end. This needs the top-up proof work (`TOPUP-PROOF-PLAN.md`) deployed first, because the duplicate check uses `proof_sha256` and the reference index from that migration.

## Acceptance checklist

- [ ] A manual top-up posts 🟡 to the channel within ~5 s, and the member's response time is unchanged.
- [ ] Re-submitting the same request (same `request_id`) doesn't post a second message.
- [ ] Approve posts ✅ with the approver's name; reject posts ❌ with the reason.
- [ ] A second top-up with the same reference or screenshot shows the ⚠️ line, naming the other top-up's member.
- [ ] The message shows the member's **full name**; with an empty name it shows their email.
- [ ] Test-mode top-ups and their approvals post **nothing**.
- [ ] A reference or name like `<b>hi</b>` shows as plain text.
- [ ] With a wrong token, top-ups and approvals still work, the outbox fills, and after the token is fixed the queued messages are delivered within a few minutes.
- [ ] Turning a switch off stops that event; turning it on resumes it.
- [ ] The test button works; staff without `system.manage` can't see the card or call `telegramStatus`/`telegramTest`.
- [ ] The token never appears in the browser network tab, function logs or the database.
- [ ] The "Open" link lands on Admin → Payments with that top-up's review open.
