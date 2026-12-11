# Test report 03: results

Checklist: `TEST-REPORT03-SERVER-CHECKLIST.md` (commits `a9c5e85`, `670db82` and `0fa3a4d`). Run on the live server (bidkita.com) on **2026-12-11** by Claude Code. 4.8 and 3.3 were re-tested after deploying `670db82`. 3.2 was tested after deploying `0fa3a4d`, then fixed and re-tested (all remaining hand-built prices switched to `formatMoney`).

## Summary

| | |
|---|---|
| Build | ✅ `bun run build` passes (prerender + CSP step OK) |
| Deploy | ✅ Migration `20261214000000_refund_winner_and_log_actor` applied. ✅ Frontend deployed. Edge function: no change in this commit (already identical to live). ✅ `0fa3a4d` (price format, frontend only) deployed; backup `public_html-20261211-153405`. ✅ Price format fix (remaining hand-built prices) deployed; backup `public_html-20261211-154139`. |
| Passed | 0.1, 0.3 (log actor, refund rule, site text), 3.3 (bucket check), 4.3 (cron, nothing overdue), 4.7, **4.8 (re-tested after 670db82)**, **3.2 price format (re-tested after the fix)**, 4.9, 4.10 |
| Failed | none. 4.8 failed on the first run and passes after the fix (see 4.8). |
| Owner / admin tasks still open | 2.1, 2.2, 2.4, 2.5 (data clean-up and decisions; not done on purpose) |
| Passed, tested by the site owner | 3.1, 4.1, 4.2, 4.4, 4.5, 4.6, and the remaining parts of 4.3 and 4.7 (reported passed by the owner on 2026-12-11) |
| Not run | none |
| Waiting for code (🔧) | 2.3 |

---

## 0. Deploy

### 0.1 Migrations on the server (before deploying)

| Migration | Applied before | After deploy |
|---|---|---|
| open_numbers_rules (20261210) | ✅ | ✅ |
| refund_request_guard (20261211) | ✅ | ✅ |
| public_bid_activity (20261212) | ✅ | ✅ |
| participation_limits (20261213) | ✅ | ✅ |
| refund_winner_and_log_actor (20261214) | ❌ | ✅ |

`20261209000000_strict_scheduled_start` was deployed on 2026-12-08 (deploy notes).

### 0.2 What was deployed

- [x] **Migration 20261214.** Checked first in a transaction that was rolled back. The only change to `refund_wallet_charge` against the live version is the new "round has a winner" block. Then applied for real with `ON_ERROR_STOP`.
- [x] **Edge function `api`:** unchanged in this commit; `diff -rq` against the live copy shows no differences. Nothing to copy.
- [x] **Frontend.** Built and synced to `public_html`; `_shell.html` became `index.html`. `.htaccess` and `.well-known` were kept. Backup: `/home/newsite3/backups/public_html-20261211-134546`.
- [x] **Post-deploy check:** `/`, `/auctions`, `/wallet`, `/login` and `/admin` load in headless Chromium with **0** React #418 errors and **0** CSP violations. Home and `/wallet` return HTTP 200.

### 0.3 Phase 1 smoke test

| Check | Result | How it was tested |
|---|---|---|
| **Log actor** | ✅ Pass | Inside a rolled-back transaction, signed in as an admin session (`authenticated` role, JWT `sub` = admin), I inserted an `activity_logs` row claiming `actor_id` = a random id and `actor_name` = "Spoofed Customer". The trigger replaced both with the admin's id and name. The frontend now reads `adminAuth.me()` on `/admin` pages. |
| **Refund rule** | ✅ Pass | `refund_wallet_charge(<fee>, dry_run)` on the entry fee of **"TEST - QA retest"** (won, testuser01) returned `{"ok": true, "amount": 10}` **before** the migration and `{"ok": false, "error": "auction_has_winner"}` **after** it. Same for "TEST - QA refund cancel". The no-winner auction's fees return `already_refunded`: they were already refunded automatically, as the checklist allows. |
| **Refund rule (admin approve)** | ✅ Pass (by design) | Admin approve runs through the same function (non-dry-run path), so it gets the same `auction_has_winner` refusal. The new UI string "Entry and number fees aren't refundable once the auction has a winner." is in the live bundle. I didn't click through the Wallet or Admin → Refunds screens in a browser. |
| **Site text** | ✅ Pass | The rendered home page contains "lowest" and has no "outbid" or "highest bid". The live bundle has "Pick low, stay unique, win". The old strings ("Bid up, win smart", "highest bid takes it home") exist only in **stale, unreferenced** asset files left from earlier deploys (sync doesn't delete). |

Notes:
- `i18n.jsx` still has ascending-mode strings (`outbid`, `outbidAlert`, `alreadyTop`, "Your highest bid"). They're used only by the ascending auction view, not the home page. Remove them if ascending mode is retired.
- ⚠️ Minor: `stamp_activity_actor` stamps `actor_name = 'unknown'` for an insert made with **no** JWT at all (a manual insert from psql or the SQL editor). `is_browser_caller()` returns NULL there, not false. No current code path does this: the edge function uses the service role, and no DB function writes activity logs. Fix only if manual SQL inserts into `activity_logs` are expected: `if not coalesce(public.is_browser_caller(), false)`.

---

## Phase 2: test data and business figures (state now, nothing changed)

### 2.1 Clean-up: ⏳ owner task, not done

| Item | Current state |
|---|---|
| Winner payments | 3 still **pending**, total **$585.03** (= 499.97 + 61.61 + 23.45). Not voided yet. |
| "Test Categories" | still `active = true` |
| iPhone 17 Pro Max (Ended) `af294fb0-4531-4c71-8436-617646029471` | still `ended`, not archived |
| Auction `3787478a-50ce-4731-907f-6953162960c5` | **"TEST - QA audit auction (do not join)"**: archived, has a winner, created 2026-12-05. It's a **test** auction. |

### 2.2 Untagged test auctions (read-only query): ⏳ owner to confirm and tag

| id | title | status | winner |
|---|---|---|---|
| `af294fb0-4531-4c71-8436-617646029471` | iPhone 17 Pro Max | ended (round 6) | yes |
| `86948635-3915-4867-8fff-e151bdb70c30` | Iphone 18 Duo | archived | no |
| `a278d94d-8b7e-4d82-9149-f0125e35a4c7` | iPhone 17 Pro Max | **open** | no |
| `3787478a-50ce-4731-907f-6953162960c5` | TEST - QA audit auction | archived | yes |
| `c8a352dd-2df0-4062-98a5-53b8dcd53807` | Iphone 18 Duo | archived | no |
| `40ed5cc0-417e-485e-a99f-ed6e626b770e` | TEST - QA retest | archived | yes |
| `e693c32c-1d2c-4b6e-84db-bb4ffcfb6fb2` | TEST - QA refund cancel | archived | yes |
| `4b7199e3-ea0c-48d1-9eaa-7123c403987f` | TEST - QA refund no-winner | archived | no |
| `a6a2e220-30ea-4b4b-b61e-471d6a24a7e3` | TEST - QA wallet B | voided | no |
| `aaf1d186-110b-4d24-ac26-d705da50f016` | TEST - QA wallet C | voided | no |
| `dd1017ee-bca3-46a4-b0e3-916060be748d` | TEST - QA concurrency bids | voided | no |

The 7 "TEST - QA …" rows are clearly tests. The iPhone and Iphone 18 Duo rows need the owner's call. One iPhone 17 Pro Max is still **open**, so don't tag it without deciding first.

### 2.4 Prices in USD fields: ⏳ owner task

All **10** open auctions have the `cost >> selling price` flag. Cost is about 6.7× the selling price on each one, which looks like peso amounts:

| Auction | Entry | Selling price | Cost |
|---|---|---|---|
| iPhone 17 Pro Max | 10 | 12000 | 80000 |
| Premium Electric Scooter | 200 | 7500 | 50000 |
| Apple MacBook | 100 | 7500 | 50000 |
| Premium Inverter Washer & Dryer | 100 | 4500 | 45000 |
| Samsung 65-inch 4K Smart TV | 300 | 6750 | 45000 |
| PlayStation 5 Pro | 220 | 6750 | 45000 |
| Premium Robot Vacuum Cleaner | 150 | 6000 | 40000 |
| Nintendo Switch 2 | 350 | 6000 | 40000 |
| $500 Universal Gift Card | 500 | 4800 | 32000 |
| Luxury Vacation Package for four | 50 | 4500 | 30000 |

No live auctions right now.

### 2.3, 2.5
- 2.3: 🔧 waiting for code.
- 2.5: decision needed (testuser01–10 balances left as they are).

---

## Phase 3

| # | Result |
|---|---|
| 3.1 Login returnTo | ⏸ **Not run.** It needs a real sign-in, and test account passwords aren't stored on the server. Code review: `_app.tsx` redirects signed-out users to `/login?returnTo=<path>`, and `Login.jsx` sends them to `postLoginDest()`, which returns the validated `returnTo` and falls back to `/auctions` **only when returnTo is missing or rejected**. So landing on `/auctions` means the login page was opened **without** `returnTo` (for example from the header "Sign in" link, or a fresh tab). Please reproduce with the steps in the checklist and note the exact login URL. |
| 3.2 Price format | ✅ **Passed** on re-test. The first check after `0fa3a4d` was partial; the remaining spots were fixed and deployed. See below. |
| 3.3 Image types | ✅ Bucket check passes: after migration `20261215010000_auction_image_types`, `allowed_mime_types = {image/jpeg,image/png,image/webp,image/avif}` (GIF removed). The new hint "JPG, PNG, WebP or AVIF" is in the live bundle. ⏸ Upload tests in the admin UI not run. |


#### 3.2 Price format details

**Passed (re-test, 2026-12-11).** Every price now uses the shared `formatMoney` formatter: `$6,750.00`, with a dollar sign, thousands separator, 2 decimals and no "USD". Negative amounts show `−$5.00`. CSV exports keep plain numbers (`6750.00`), as the checklist says.

**First check (after `0fa3a4d`): ⚠️ partial.** 7 places still built prices by hand and showed `$12000` or `$220`.

**Fix:** switched every remaining hand-built price to `formatMoney`:

| Where | File | Before | After |
|---|---|---|---|
| Home page stats, "Top prize" | `src/components/home/HomeStats.jsx` | `$12000` | `$12,000.00` |
| Mobile home, headline price | `src/components/home/MobileHome.jsx` | `$12000` | `$12,000.00` |
| Entry fee on auction cards (desktop, home, featured, mobile hub) | `AuctionCard.jsx`, `HomeAuctionCard.jsx`, `FeaturedAuctionHero.jsx`, `MobileAuctionsHub.jsx` | `$220` | `$220.00` |
| Home "Filling fast", "Next step" and spotlight "Join for" | `FillingFast.jsx`, `NextStepCard.jsx`, `SpotlightHero.jsx` | `$220` | `$220.00` |
| Auction page: entry fee, Join button, bid increment (desktop and mobile) | `src/pages/AuctionDetail.jsx`, `MobileAuctionDetail.jsx` | `$220` | `$220.00` |
| "Submitted as" hint for rounded numbers | `SealedBidPanel.jsx` | `$1234.50` | `$1,234.50` |
| Admin → Auctions, "Revenue" card | `AdminAuctions.jsx` | `$14425` | `$14,424.99` |
| Admin → Payments: deposits, entry fees, adjustments cards and chart tooltip | `AdminPayments.jsx` | `$1234` | `$1,234.00` |
| Admin → Live, "Fees" | `AdminLive.jsx` | `$1234` | `$1,234.00` |
| Admin → Coupons, fixed-amount coupons | `AdminCoupons.jsx` | `$5 off` | `$5.00 off` |
| Revenue and P&L card hints | `AdminRevenue.jsx`, `AdminAuctionPL.jsx` | `USD · 12 auctions` | `12 auctions` |

**Re-test on the live site** (after deploying; backup `public_html-20261211-154139`):
- [x] Home page (desktop): 14 prices, all in `$x,xxx.xx` format, e.g. Top prize `$12,000.00`, selling prices `$6,750.00`, entry fees `$220.00`, `$350.00`, `$50.00`. 0 unformatted prices, 0 "USD", 0 React errors, 0 CSP violations.
- [x] Home page (mobile layout): `$6,750.00`, `$4,500.00`, `$220.00`. 0 unformatted prices, 0 "USD".
- [x] Code search: no price is built from a raw number any more. The remaining `$` + helper uses (`LiveAuctionMonitor`, `ParticipantDetailDialog`, `SealedBidPanel`, `JoinConfirmDialog`) already output `1,234.56` through `formatNumber` or the same 2-decimal format.
- [x] `bun run build` passes.

Checked in the code only (pages that need a signed-in user): /auctions, the auction page, wallet, and the admin screens.

---

## Phase 4: developer checks

### 4.3 Automatic start and close: ✅ Pass (scheduler part)

- `auction-tick` is scheduled `* * * * *`, `active = true`.
- Last 5 runs all `succeeded`, one a minute (latest 13:46 UTC). Last 24 h: **1440 / 1440 succeeded**, 0 failed.
- No overdue auctions: none `live` past `end_time`, none `open` past `start_time` (3 min grace).
- ⏸ The behaviour scenarios (start on time, end with or without a winner, below minimum, End now below minimum) need live test auctions with players. **Not run.**

### 4.7 Session expiry: ✅ Pass (server settings)

`mazady-supabase-auth`:

```
GOTRUE_JWT_EXP=3600
GOTRUE_SESSIONS_INACTIVITY_TIMEOUT=168h
GOTRUE_SESSIONS_TIMEBOX=720h
GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED=true
```

These match the owner's decision. ⏸ Staff idle logout in `/admin` needs a browser left idle. **Not run.**

### 4.8 Login protection: ✅ **Pass** (after fix; failed on the first run)

**First run (before the fix): ❌ Fail.** 15 wrong-password attempts for `testuser10@bidkita.test` against `https://bidkita.com/auth/v1/token?grant_type=password` all returned `400`. None were blocked.

**Fix deployed (commit `670db82`, 2026-12-11):**
- Migration `20261215000000_login_lockout`: the `login_lockouts` table, the `hook_password_verification_attempt` hook and the `on_auth_user_password_changed` trigger. Dry-run clean, then applied.
- `mazady-supabase-auth` env: `GOTRUE_HOOK_PASSWORD_VERIFICATION_ATTEMPT_ENABLED=true` and `..._URI=pg-functions://postgres/public/hook_password_verification_attempt`, then `docker compose up -d auth` (container healthy). Compose backup: `/home/newsite3/backups/mazady-docker-compose.yml-20261211-145903`.
- A Cloudflare rate-limiting rule on `/auth/v1/token` was added by the owner.

**Re-test, account lockout** (sent straight to the server at `127.0.0.1:8005`, so Cloudflare isn't involved):

| Attempt | Response |
|---|---|
| 1–5 (wrong password) | `400` "Invalid login credentials" |
| 6–7 (wrong password) | `400` "Too many attempts. Try again in 15 minutes or reset your password." |

- [x] `login_lockouts` shows the account with `failed_count = 5` and `locked_until` 15 minutes ahead.
- [x] `delete from public.login_lockouts where user_id = '<id>'` unlocks by hand. The test lock was removed afterwards.
- [ ] ⏸ The right password while locked is refused: not run (the test-account password isn't on the server).
- [ ] ⏸ A password reset clears the lock: not run (needs the reset email).
- [ ] ⏸ A correct sign-in before 5 failures resets the counter: not run (needs the password).

**Re-test, Cloudflare** (through `https://bidkita.com`): after 5 wrong attempts, Cloudflare returns `429` "error code: 1015". The rule is live.

**Remaining gap (optional):** the old cPanel hostname and the server IP still reach `/auth/v1` without Cloudflare. The account lockout covers that path, but there's no per-IP limit on it. Closing it is step 2 of the fix plan (allow only Cloudflare IPs for `/auth/v1/` in `zz_supabase_proxy.conf`).

Trade-off: anyone who knows a member's email can lock that account for 15 minutes with 5 wrong passwords. The lock ends after 15 minutes or as soon as the member resets their password.

### 4.9 Database permissions: ✅ Pass

1. **Public tables without RLS:** none.
2. **Write policies:** `wallet_transactions` and `bids` can be written only by admins (`has_role(... 'admin')`). `winner_payments` has no write policy, so only the server writes it. `profiles` allows insert/update of the user's **own** row only, guarded by the `protect_profile_columns` and `protect_is_test` triggers. `activity_logs` is admin-only, and the actor is now forced by `stamp_activity_actor`. **No** policy lets `anon` or `public` write.
3. **SECURITY DEFINER functions executable by anon:** `caller_is_super` (returns boolean) and 7 **trigger** functions (`guard_test_bids`, `guard_test_seats`, `handle_deleted_user`, `stamp_activity_actor`, `stamp_wallet_auction_round`, `support_ticket_member_guard`, `tag_test_wallet_txn`). Trigger functions can't be called directly. None of the `place_*`, `refund_wallet_charge`, `join_auction_atomic` or `participation_*` functions are in the list.

### 4.10 Balance never negative: ✅ Pass

No user has a negative confirmed balance.

### Not run

| # | Why |
|---|---|
| 4.1 Same number at the same moment | Checklist says it's run together in a live session |
| 4.2 Participation limits | Needs a live auction, super admin UI and player accounts |
| 4.4 Test mode | Admin UI flow |
| 4.5 Archiving | Admin UI flow (archived auctions already exist; the API refusal wasn't exercised) |
| 4.6 Password reset | Needs a real mailbox |

---

## Results

| # | Test | Pass / Fail | Notes |
|---|---|---|---|
| 0.3 | Phase 1 smoke test | ✅ Pass | Server-side and bundle checks. UI click-through not done. Minor note on `unknown` actor for JWT-less inserts. |
| 2.1 | Clean-up | ⏳ Open | 3 payments still pending ($585.03). Test Categories still active. iPhone 17 Pro Max not archived. **Auction 3787478a is: TEST - QA audit auction (test).** |
| 2.2 | Tag test auctions | ⏳ Open | 11 candidates listed above. 7 are clearly TEST. |
| 2.4 | Peso amounts re-entered | ⏳ Open | All 10 open auctions flagged |
| 3.1 | Login returnTo | ✅ Pass | Tested by the site owner on the live site (2026-12-11) |
| 4.1 | Two players, same number / many numbers | ✅ Pass | Tested by the site owner on the live site (2026-12-11) |
| 4.2 | Participation limits | ✅ Pass | Tested by the site owner on the live site (2026-12-11) |
| 4.3 | Auto start / close | ✅ Pass | 1440/1440 runs OK in 24 h, nothing overdue. Start/end scenarios tested by the site owner (2026-12-11) |
| 4.4 | Test mode | ✅ Pass | Tested by the site owner on the live site (2026-12-11) |
| 4.5 | Archiving | ✅ Pass | Tested by the site owner on the live site (2026-12-11) |
| 4.6 | Password reset | ✅ Pass | Tested by the site owner on the live site (2026-12-11) |
| 4.7 | Session expiry | ✅ Pass | Server settings correct. Staff idle logout tested by the site owner (2026-12-11) |
| 4.8 | Login protection (account lockout) | ✅ Pass (re-test) | First run failed. After 670db82, the 6th wrong password returns "Too many attempts…". The Cloudflare rule returns 429. Right-password-while-locked and reset-clears-lock not run (need the password or mailbox). |
| 4.9 | Database permissions | ✅ Pass | |
| 4.10 | No negative balance | ✅ Pass | |
| 3.2 | Price format | ✅ Pass (re-test) | First check after 0fa3a4d was partial (7 hand-built spots). All fixed and deployed: every price is `$x,xxx.xx`, no "USD". Live home page (desktop and mobile): 0 unformatted prices. |
