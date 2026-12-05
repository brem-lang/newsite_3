# Plan: wallet overdraw fix + session expiry

Status (2026-12-05): Part 1 migration written
(`supabase/migrations/20261205000000_wallet_user_lock.sql`), not yet run on the
database or tested. Safety net written too
(`20261205010000_wallet_no_overdraw.sql`: trigger rejecting entry-fee / bid-fee /
extra-bid charges that would take the wallet below 0; admin adjustments,
refunds and winner charges are not covered on purpose). Run both, in order.
Part 2 steps 2 + 3 done in the front end (uncommitted, build passes, not
browser-tested): `StaffSessionGuard.jsx` (staff 30 min idle / 12 h max +
warning), expiry toast + guard re-run in `AuthContext.jsx`, 401 refresh-or-sign-out
in `base44Client.ts` `functions.invoke`. Step 1 (GoTrue env vars) is a server
config change still to do.

---

## Part 1 — Stop the wallet from going negative

### The problem

Joining an auction (entry fee) and placing a bid that has a fee both check the
user's balance and then charge it. Each check is protected by a lock on the
**auction**, not on the **user**. So two charges for the same user on two
*different* auctions can run at the same time, both see the same balance, and
both pass.

Example: wallet ₱100, two auctions with a ₱100 entry fee joined at the same
moment (two tabs / double tap) → both succeed → wallet = **-₱100**.

`buy_bid_credits` already prevents this with a per-user lock. The other three
functions don't.

| Function | Latest definition | Charges | Per-user lock |
|---|---|---|---|
| `join_auction_atomic` | `20260831131720_*.sql` | entry fee | ❌ |
| `place_ascending_bid` | `20260901085729_*.sql` (body in `20260901085656_*.sql`) | bid fee | ❌ |
| `place_closest_bid` | `20260909205919_*.sql` | bid fee | ❌ |
| `buy_bid_credits` | `20260901085656_*.sql` | extra bids | ✅ |

### The fix

New migration `supabase/migrations/20261205000000_wallet_user_lock.sql` that
re-creates the three functions (copied from their latest definitions) with one
added line, placed **after** the auction `select ... for update` and **before**
the balance check:

```sql
perform pg_advisory_xact_lock(hashtextextended(_user_id::text, 0));
```

- Same lock key as `buy_bid_credits`, so all four functions queue behind each
  other for the same user.
- Lock order stays **auction row → user lock** everywhere (same as
  `buy_bid_credits`), so no deadlocks.
- In the two bid functions, take the lock only inside `if fee > 0`, so free
  bids don't wait on it.
- The lock releases automatically at the end of the transaction. Other users
  are unaffected.
- Keep the existing `revoke` / `grant ... to service_role` lines.

### Optional safety net

Add a check that runs after a debit is inserted and raises an error if the
user's confirmed balance would drop below 0. This catches any future code path
that charges the wallet without the lock. Recommended, but it is a second step
after the lock is in.

### Test

1. Test user with ₱100, two live auctions with a ₱100 entry fee.
2. Fire both joins in parallel (e.g. `Promise.all` of two `joinAuction` calls).
3. Expect: one `ok`, one `insufficient_balance`; wallet = ₱0, never negative.
4. Repeat with two bid-fee bids on different auctions with balance for one fee.
5. Normal flow: single join, single bid, buy credits still work.

### Deploy

SQL only. No edge-function or front-end change needed. Run the migration on
the self-hosted database; it is safe to run while the site is live.

---

## Part 2 — Session expiry (recommendation)

### Now

- Login token (JWT) lifetime is set in the self-hosted Supabase (GoTrue)
  config, which is not in this repo — needs checking.
- Customer sessions live in `localStorage` and refresh forever: a customer is
  never signed out unless they log out.
- Staff sessions live in `sessionStorage` (end when the tab closes) but also
  refresh forever while the tab is open.
- When a session does die, the app signs out quietly with no message.

### Recommended settings

| Setting | Customers | Staff (/admin) |
|---|---|---|
| Login token (JWT) lifetime | 1 hour | 1 hour |
| Refresh token rotation | On (reuse interval 10 s) | On |
| Sign out after inactivity | **7 days** | **30 minutes** |
| Maximum session length | **30 days** | **12 hours** |

Why: customers hold wallet money, so a session shouldn't live forever, but
signing them out mid-auction is bad — 7 days idle / 30 days max is the usual
balance for this kind of site. Staff can move money and see personal data,
so they get a short idle limit.

### How

1. **Server (GoTrue env vars, self-hosted config):**
   ```
   GOTRUE_JWT_EXP=3600
   GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED=true
   GOTRUE_SECURITY_REFRESH_TOKEN_REUSE_INTERVAL=10
   GOTRUE_SESSIONS_INACTIVITY_TIMEOUT=168h   # 7 days
   GOTRUE_SESSIONS_TIMEBOX=720h              # 30 days
   ```
   These apply to every account, so they carry the customer limits.

2. **Staff limits (front end, `/admin` only):** staff and customers share one
   auth server, so the shorter staff limits are enforced in the admin app:
   - Track the last mouse / key / touch activity.
   - After 30 minutes idle → `supabaseAdmin.auth.signOut()` and send to the
     admin login with a "signed out due to inactivity" message.
   - Store the sign-in time; after 12 hours → same sign-out.
   - Show a "you'll be signed out in 2 minutes — stay signed in?" warning first.

3. **Clear message when a session expires (both areas):**
   - In `AuthContext`, when a `SIGNED_OUT` event arrives that the user did not
     trigger, show a "Your session has expired, please sign in again" toast
     and redirect to `/login?returnTo=<current page>`.
   - When an API call returns 401 (e.g. while bidding), do the same instead of
     showing a generic error.

### Test

- Temporarily set `GOTRUE_SESSIONS_INACTIVITY_TIMEOUT=2m`, sign in, wait,
  reload → redirected to login with the expiry message and back to the
  original page after signing in.
- Admin: set the idle limit to 1 minute in dev → warning, then sign-out.
- Active bidding keeps the session alive (no sign-out while a user is active).

---

## Order of work

1. Part 1 migration (small, highest risk to money) → test → deploy.
2. Part 2 step 3 (expiry message + 401 handling).
3. Part 2 step 2 (staff idle / max session).
4. Part 2 step 1 (GoTrue settings) — last, once the app handles expiry nicely.
