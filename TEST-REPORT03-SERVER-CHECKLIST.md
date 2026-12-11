# Test report 03: server checklist for phases 2, 3 and 4

Source: `bidkita-test-report03.pdf` (test of 2026-12-11). Written 2026-12-11.

Use this on the **live server**. Each test says what to do, what should happen, and has a box to tick. Write anything unexpected in the **Results** table at the end.

## Status first

| Phase | What | Code status | Can you test it now? |
|---|---|---|---|
| 1 | Log actor, site text, no refund when there's a winner | Done, **not deployed** | Yes, after deploying (section 0) |
| 2 | Test data and business figures | **Partly needs code** | Clean-up: yes. Items marked 🔧: not yet |
| 3 | Price format, image types, login returnTo | Image types ready; price format needs code | 3.1 and 3.3 |
| 4 | Developer checks (concurrency, auto close, sessions, RLS…) | Nothing to build | Yes |

🔧 = needs a code change that hasn't been written yet. Skip those steps until it ships.

---

## 0. Deploy first

The 2026-12-11 test showed old behaviour (for example, End now ignored the minimum number of participants, which is fixed in code). So the live site is behind the repo.

### 0.1 Check which migrations are on the server

Run in the Supabase SQL editor (read-only):

```sql
select 'open_numbers_rules (20261210)'        as migration, exists (select 1 from information_schema.columns where table_schema='public' and table_name='auctions' and column_name='max_extra_numbers') as applied
union all select 'refund_request_guard (20261211)', to_regprocedure('public.refund_wallet_charge(uuid,boolean)') is not null
union all select 'public_bid_activity (20261212)',  exists (select 1 from pg_proc where proname='recent_bid_activity' and 'burned' = any(proargnames))
union all select 'participation_limits (20261213)', to_regprocedure('public.place_closest_bids(uuid,uuid,numeric[],text)') is not null
union all select 'refund_winner_and_log_actor (20261214)', exists (select 1 from pg_trigger where tgname='stamp_activity_actor');
```

### 0.2 Apply what's missing, in this order

- [ ] `20261209000000_strict_scheduled_start.sql` (no marker query; check your deploy notes, or test it by behaviour in 4.3)
- [ ] `20261210000000_open_numbers_rules.sql`
- [ ] `20261211000000_refund_request_guard.sql`
- [ ] `20261212000000_public_bid_activity.sql`
- [ ] `20261213000000_participation_limits.sql`
- [ ] `20261214000000_refund_winner_and_log_actor.sql`
- [ ] Deploy the `api` edge function
- [ ] Build (`npm run build`) and upload the front end

**Order matters:** SQL, then the edge function, then the front end.

### 0.3 Phase 1 smoke test (5 minutes)

- [ ] **Log actor:** in one browser, sign in as a customer on the site and as an admin in /admin. In /admin, credit a test user $1. Admin → Activity logs: the new `wallet.adjust` row shows the **admin's** name.
- [ ] **Site text:** the home page (hero, How it works, About, footer) says "lowest unique number wins". Nowhere says "ascending", "outbid" or "highest bid takes it home".
- [ ] **Refund rule:** as testuser01 (who won "QA retest"), go to Wallet. Its entry fee has **no** "Request refund" button. An entry fee from an auction that ended **without** a winner still has the button (unless it was already refunded automatically).
- [ ] **Refund rule (admin):** if an old pending refund request for a won round exists, approving it in Admin → Refunds fails with "This round had a winner…".

---

## Phase 2: test data and business figures

### 2.1 Clean-up you can do now (admin panel, no code)

- [ ] **Winner payments:** Admin → Winner payments: set the 3 test payments ($499.97, $61.61, $23.45) to **void**. Don't mark them paid.
  - ⚠️ Known bug: the **Unpaid wins** card counts every payment that isn't `paid`, voided ones included, so the count won't drop yet. Fix 🔧 in 2.3.
- [ ] **Test Categories:** Admin → Categories: switch **Active** off for "Test Categories". Expected: it disappears from the home page and the category list for visitors.
- [ ] **iPhone 17 Pro Max** (Ended): Archive it.
- [ ] **Auction `3787478a-50ce-4731-907f-6953162960c5`:** open it in the admin and note what it is (test or real) in the Results table.

### 2.2 Tag the test auctions (SQL, now)

Auctions created by hand are never tagged as test, so Analytics counts them. From the SQL editor (which runs as the server, so it's allowed) you can tag them.

1. Find them first (read-only):

```sql
select id, title, status, round, winner_id is not null as has_winner, created_date
from public.auctions
where not is_test
  and (title ilike 'TEST%' or title ilike '%QA %' or title ilike '%iphone 17 pro max%' or title ilike '%iphone 18 duo%')
order by created_date;
```

2. Check the list, then tag **only** the ids you are sure are tests:

```sql
update public.auctions set is_test = true
where id in ('<id-1>', '<id-2>' /* … */);
```

Expected after tagging:
- [ ] Analytics: the TEST auctions no longer count in live/open/ended counts, product cost, or Unpaid wins (once 2.3 fixes the void counting).
- ⚠️ Known gap: **entry fees and number fees paid by testuser01–10 still count in Gross income**, because wallet rows take their test tag from the account, not the auction. Fix 🔧 in 2.3.
- Don't tag the testuser01–10 **accounts** as test unless they'll only ever play test-mode auctions: a test account is blocked from real auctions and the other way round.

### 2.3 🔧 Needs code first

| Change | How to test once shipped |
|---|---|
| **"Mark as test" button** on an auction (super admin only, server action) | [ ] Mark a finished TEST auction as test: it disappears from Analytics. [ ] A non-super admin doesn't see the button, and the API refuses them. [ ] Tagging is logged in Activity logs. |
| **Analytics skips fees from test auctions** (wallet rows whose auction `is_test`) | [ ] Note Gross income → tag one TEST auction → Gross income drops by that auction's fees. |
| **Unpaid wins counts only `pending`** (void and paid are excluded) | [ ] After 2.1, Unpaid wins = 0 (or only real ones). |
| **Price sanity warning** in the auction form (#1) | [ ] Edit "$500 Universal Gift Card": a warning shows when product cost is far above the selling price (32000 vs 4800). [ ] A normal USD auction shows no warning. Saving still works (warning only). |

### 2.4 Peso amounts in USD fields (#1): owner task

No code can guess the right dollar prices, so the owner re-enters them. This list helps (read-only):

```sql
select id, title, status, entry_fee, target_price as selling_price, cost_price, extra_bid_price,
       case when cost_price > coalesce(target_price, 0) * 3 and cost_price > 0 then 'cost >> selling price' end as flag
from public.auctions
where status in ('open', 'live') and not is_test
order by cost_price desc nulls last;
```

- [ ] Each open auction re-entered in USD by the owner (note them in Results).
- [ ] Live auctions: prices are locked while live. Cancel & refund, then recreate, or wait until they end.

### 2.5 testuser01–10 balances: decision needed

Pick one, then tick:
- [ ] **Leave them**: they're needed for the next test round (recommended until launch).
- [ ] **Zero them** with admin **Debit** adjustments (each one is logged under your name now).

---

## Phase 3: display fixes

### 3.1 Login returnTo (can test now)

The report said: logging in from `/login?returnTo=/wallet` opened `/auctions`. The code looks correct, so this needs a reproduction:

1. Sign out. Open `https://<site>/wallet` directly; you should be sent to `/login?returnTo=%2Fwallet` (check the address bar).
2. Sign in.
- [ ] Expected: you land on `/wallet`.
- If you land on `/auctions`, note: the exact URL of the login page, whether the welcome tour appeared, the browser, and whether it was the account's first login. Put it in Results.

### 3.2 Price format (#7): code ready, deploy the front end

After deploying the front end, every price is "$6,750.00": dollar sign, thousands separator, 2 decimals, no "USD" before or after. Negative amounts show "−$5.00". CSV exports keep plain numbers (6750.00) so spreadsheets can read them. Top-up amounts in pesos still show "₱".
- [ ] Check: home cards, /auctions, auction page (price, entry fee, extra number price, Submit button), wallet history, receipts, winner payment page, admin auctions list, Analytics, Live monitor, Refunds, Winner payments.

### 3.3 Image types (#8): JPG, PNG, WebP or AVIF only

Owner decision (2026-12-11): GIF is **not** accepted. Migration `20261215010000_auction_image_types` limits the `auction-images` bucket to these four types.

- [ ] Check the bucket: `select allowed_mime_types from storage.buckets where id = 'auction-images';` → `{image/jpeg,image/png,image/webp,image/avif}`.
- [ ] Admin → auction → image → upload a JPG, a PNG, a WebP and an AVIF: each is accepted. The hint says "JPG, PNG, WebP or AVIF".
- [ ] Upload a `.gif`: the file picker doesn't offer it; drag-and-drop shows "Only JPG, PNG, WebP or AVIF images are allowed".
- [ ] Paste an image URL ending in `.gif`: a red message appears under the field, and Save is refused with the same message.
- [ ] A file over 10 MB is refused.

---

## Phase 4: developer checks (ready now)

### 4.1 Two players, same number, same moment

We'll run this one together in a live session. The method and tooling are decided then. The setup and the checks below stay the same.

**Set up the auction** (admin): Open Numbers, selling price $500, free numbers ≥ 5, starts in 2 minutes, runs 30 minutes. In "Fair participation limits": max per user 0, cooldown 0. At least 2 test accounts with verified emails join it. Wait for it to go live.

**Same number:** two players submit the same number (for example 12.34) at the same moment.

- [ ] No server errors. Each player sees either "accepted" or "cancelled (duplicate)".
- [ ] Database check:

```sql
select p.email, b.amount, b.burned, b.fee_charged, b.created_date
from public.bids b join public.profiles p on p.id = b.user_id
where b.auction_id = '<auction id>' and b.amount = 12.34
order by b.created_date;
```

  Expected: **one row per account, all `burned = true`**, `fee_charged = 0` (free numbers), no extra rows.
- [ ] Each account's "Your numbers" went up by exactly 1, and both got the "Your number was cancelled" notification (or the toast).

**Many different numbers at once:** each player submits several different numbers at the same moment.

- [ ] No server errors.
- [ ] Nobody has more numbers than free + extra allows. Extra numbers were charged exactly once each (Wallet history).

**Clean up:** Admin → the auction → **Cancel & refund**. Every account gets its entry fee and number fees back.

### 4.2 Participation limits (new, 2026-12-11)

Use one test auction (Open Numbers, live). You must be signed in to /admin as a **super admin**.

- [ ] **Super admin only:** as a normal admin, the 3 limit fields are greyed out. As super admin they're editable.
- [ ] **Per auction:** set max per user = 3. As a player, submit 3 numbers, then a 4th → refused with "You have reached your maximum participation limit for this auction…". The Submit button is disabled.
- [ ] **Cancelled numbers count:** a number cancelled as a duplicate still counts toward the 3.
- [ ] **Topping up doesn't help:** add $50 to that player's wallet → still refused.
- [ ] **Cooldown:** set cooldown = 30 s, max per user = 0. Submit, then submit again at once → "Please wait … before your next submission." with the seconds left. After 30 s it works.
- [ ] **Daily:** Admin → Settings → General → "Max submissions per user per day" = (numbers this player already submitted today + 1). Submit 1 → ok. Submit again, also in **another** auction → "You have reached your daily participation limit. You can participate again tomorrow."
- [ ] **Reset:** set the daily limit back to 0 (or your chosen value) when done.
- [ ] **Per request** (API only; the site sends one number at a time): with max per request = 1, a request with `"amounts": [1.01, 1.02]` → `too_many_per_request:1`.

### 4.3 Automatic start and close by time (TC-AUC-03, TC-BID-06)

The server runs `auction-tick` every minute (pg_cron).

- [ ] Cron is alive:

```sql
select jobname, schedule, active from cron.job where jobname = 'auction-tick';
select status, start_time, return_message from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'auction-tick')
order by start_time desc limit 5;
```

  Expected: `active = true`, recent runs `succeeded` within the last minute or two.
- [ ] **Starts on schedule:** create an auction starting in 3 minutes, 5 minutes long. It turns **Live** within ~1 minute of the start time, **not** on the first join (strict start).
- [ ] **Ends on time with a winner:** two players submit different numbers. At the end time (+ up to 1 min) it turns **Ended**, the lowest unique number wins, and the winner gets a payment request.
- [ ] **Ends with no winner:** players submit only duplicate numbers → Ended, "no winner", and everyone is refunded automatically (entry and number fees).
- [ ] **Below minimum:** minimum participants 3, only 1 joins → at the end time, refunded, no winner.
- [ ] **End now below minimum (admin):** same setup, press End now → refund, not a winner (this was ❌ in the report).

### 4.4 Test mode / demo auction (TC-AUC-04)

Admin → Test mode:
- [ ] Create a test auction → it's tagged test and **not** counted in Analytics. Note whether normal visitors can see it.
- [ ] Test seats can join and bid. A real account is refused ("This is a test auction…").
- [ ] Stop test auctions → they end. Delete test data → the test auctions, bids and test wallet rows are gone. Real data is untouched (compare Analytics before and after).

### 4.5 Archiving (TC-AUC-05)

- [ ] Archive an **Ended** auction: it disappears from /auctions and the home page.
- [ ] Its results page, bids, payments and wallet history are still there.
- [ ] An archived auction can't be joined or bid on (the API refuses with "Auction ended").

### 4.6 Password reset (TC-AUTH-04): needs a real mailbox

- [ ] /forgot-password → the email arrives within a few minutes. Note the sender (the cPanel SMTP setup for `no-reply@bidkita.ph` may not be deployed yet).
- [ ] The link opens the reset page and the new password works. The old one doesn't.
- [ ] Using the same link a second time fails.

### 4.7 Session expiry (TC-AUTH-05)

On the server, check the auth container settings (container name may differ):

```bash
docker exec supabase-auth env | grep -E "JWT_EXP|SESSIONS_INACTIVITY|SESSIONS_TIMEBOX"
```

Owner decision (QA-FAIL-RESULTS-PLAN.md): `GOTRUE_JWT_EXP=3600`, `GOTRUE_SESSIONS_INACTIVITY_TIMEOUT=168h` (7 days), `GOTRUE_SESSIONS_TIMEBOX=720h` (30 days).
- [ ] The values match. If they're missing, add them to the auth service env and restart it (see WALLET-AND-SESSION-PLAN.md).
- [ ] Staff idle logout in /admin works as configured (leave /admin idle and check that it signs you out).

### 4.8 Login protection (TC-SEC-02)

Failed on 2026-12-11: no limit at all. Fix: lock an account for 15 minutes after 5 wrong passwords in 15 minutes (migration `20261215000000_login_lockout`).

Server setup, once:
1. Check the auth image is recent enough for the hook: `docker inspect mazady-supabase-auth --format '{{.Config.Image}}'`.
2. Add to the auth container's env, then restart it:
   ```
   GOTRUE_HOOK_PASSWORD_VERIFICATION_ATTEMPT_ENABLED=true
   GOTRUE_HOOK_PASSWORD_VERIFICATION_ATTEMPT_URI=pg-functions://postgres/public/hook_password_verification_attempt
   ```
3. Optional, IP limit as a second layer: `GOTRUE_RATE_LIMIT_HEADER=CF-Connecting-IP` (only if the origin accepts traffic from Cloudflare alone).

Tests, with one test account:
- [ ] Wrong passwords 1–5: "Invalid login credentials".
- [ ] 6th attempt, wrong **or right** password: "Too many attempts. Try again in 15 minutes or reset your password." Same on the login page.
- [ ] `select * from public.login_lockouts;` shows the account with `failed_count = 5` and `locked_until` about 15 min ahead.
- [ ] Reset the password from the email link → sign in with the new password works straight away (the lock is cleared).
- [ ] A correct sign-in before reaching 5 wrong passwords resets the counter (the row disappears).
- [ ] Clean-up: `delete from public.login_lockouts where user_id = '<id>';` unlocks by hand.

### 4.9 Database permissions (TC-SEC-01, read-only)

```sql
-- 1. Public tables WITHOUT row-level security (should be none, or only intentional ones)
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity order by 1;

-- 2. Every policy, to review who can read/write what
select tablename, policyname, roles, cmd, qual, with_check
from pg_policies where schemaname = 'public' order by tablename, cmd;

-- 3. SECURITY DEFINER functions anonymous visitors can call (review each one)
select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
order by 1;
```

- [ ] Query 1: empty, or each table listed has a reason.
- [ ] Query 2: `wallet_transactions`, `bids`, `winner_payments`, `profiles` and `activity_logs` aren't writable by customers beyond their own rows. Nothing is open to `anon` except public reads.
- [ ] Query 3: the bid and wallet functions (`place_*`, `refund_wallet_charge`, `join_auction_atomic`, `participation_*`) are **not** in the list.

### 4.10 Balance never negative (TC-WAL-04)

```sql
select user_id, round(sum(amount), 2) as balance
from public.wallet_transactions where status = 'confirmed'
group by user_id having sum(amount) < 0;
```

- [ ] No rows.

---

## Results

| # | Test | Pass / Fail | Notes (what happened, screenshots, auction id) |
|---|---|---|---|
| 0.3 | Phase 1 smoke test | | |
| 2.1 | Clean-up | | Auction 3787478a is: |
| 2.2 | Tag test auctions | | |
| 2.4 | Peso amounts re-entered | | |
| 3.1 | Login returnTo | | |
| 4.1 | Two players, same number / many numbers | | |
| 4.2 | Participation limits | | |
| 4.3 | Auto start / close | | |
| 4.4 | Test mode | | |
| 4.5 | Archiving | | |
| 4.6 | Password reset | | |
| 4.7 | Session expiry | | |
| 4.8 | Login protection (account lockout) | | |
| 4.9 | Database permissions | | |
| 4.10 | No negative balance | | |
