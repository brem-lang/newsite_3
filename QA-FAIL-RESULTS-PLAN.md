# QA fail results: status and fix plan

Source: `BidKita-Check-Fail-Results.pdf` (test run 2026-12-05). Code checked against `main` @ `a2aabf2` on 2026-12-06.

Nothing here has been browser-tested. "Fixed" means the code at HEAD handles it. It does not mean the deployed site does.

## Status at a glance

| ID | Sev | Defect | Status in code | Action |
|----|-----|--------|----------------|--------|
| D-01 | Med | Wallet credit/debit has no confirmation | **Not fixed** (server role check exists) | Add a confirm step + required reason |
| D-02 | Med | `auction.created` not logged | **Not fixed** | Log create (and update) |
| D-03 | Med | `$` vs `₱` inconsistency | **Fixed by design** (site switched to USD) | Retest after deploy; small cleanup |
| D-04 | Low | React hydration error #418 | **Unknown**, needs a browser repro | Investigate |
| D-05 | Low | Auction published without image | **Partly**: a generic fallback image renders, nothing is required | Require image to save, or use a branded placeholder |
| D-06 | Low | Activity log: no date column, not newest-first | **Half**: default sort is `-created_date` in code; date column missing | Add date column + date filter |
| D-07 | Low | `/auctions` redirects visitors to login | **Not fixed** | Decide rule (needs owner decision) |
| D-08 | Med | Goes Live on first join, page says "when all seats are filled" | **Not fixed**: the server does it on purpose, the copy is wrong | Fix the copy |
| D-09 | Med | Bid below minimum auto-raised instead of rejected | **Server OK**; client UX misleading | Fix the bid buttons |
| D-10 | Low | Entry fee paid on one click | **Not fixed** | Add join confirmation |
| D-11 | Low | User can outbid themselves | **Not fixed** (no check anywhere) | Block in DB function + UI (needs owner decision) |
| D-12 | Med | Session token in localStorage | **Not fixed** | Add CSP now; cookies later |

Also from the test cases:
- **FT-03**: limits are enforced only by HTML `min`. The DB only checks `bid_increment > 0`. Add server-side checks (see D-02/D-05 section).
- **FT-14 / FT-19 / FT-20** are "needs review". They map to D-07, D-09 and D-11.

---

## Owner decisions (2026-12-06)

- **D-07:** `/auctions` stays members-only.
- **D-11:** block self-outbidding.
- **D-05:** show a branded placeholder (images stay optional).
- **D-08:** "starts on the first join" is the rule. Fix only the copy.

## Implemented 2026-12-06 (uncommitted, build passes, not browser-tested, migration not run)

| ID | Change |
|----|--------|
| D-01 | `ParticipantDetailDialog` + `AdminUsers`: the reason is required, and a confirm dialog shows the amount (Participants also shows balance before → after). Participants now logs `wallet.adjust`. |
| D-02 | `AuctionFormDialog` logs `auction.created` (key settings) and `auction.updated` (changed fields only). AdminAuctions now uses `targetType: "auction"`, matching the lifecycle logs. |
| D-05 | The `Image` fallback (`src/components/ui/image.jsx`) is now a BidKita gavel badge + "Photo coming soon". It is used for every missing or broken image. |
| D-06 | Activity log: Date column (first), Source and Details columns, newest first, read-only (no add/edit/delete). `AdminCrudTable` gained a `datetime` cell type. No date-range filter yet. |
| D-07 | Kept private. The signed-out homepage "Auctions" link now reads "Sign in to see all auctions" → `/login?returnTo=/auctions`. |
| D-08 | `startsWhenFull` → `startsOnFirstJoin` ("Starts when the first participant joins") in all 7 places. |
| D-09 | A typed amount is never overwritten when the price moves, and the field only tracks the minimum until the member edits it. Mobile review step rejects too-low/empty amounts instead of substituting the minimum. The too-low message shows the minimum. The desktop sticky button is labelled "Bid minimum · $X". |
| D-10 | New `JoinConfirmDialog`: fee, wallet before → after, refund note. Skipped for free entry. |
| D-11 | Migration `20261206000000_qa_fixes.sql`: `place_ascending_bid` returns `already_top` when the caller is the leader. The UI blocks early with "You already hold the top bid". Sealed mode is unaffected. |
| FT-03 | Same migration: `NOT VALID` check constraints on `auctions` (entry_fee ≥ 0, start_price ≥ 0, bid_increment ≥ 0.01, duration ≥ 1 min, seats ≥ 1, bid_fee ≥ 0). |

**Done 2026-12-07 (deployed, checked headless on every public page: no #418, no CSP violation):**
- D-04: the shell is prerendered for `/` but served on every URL, and each route's first render (its own pending screen) differed from it, so #418 fired on every page except `/` and `/admin`. `__root.tsx` now renders the same `AppShellSkeleton` for the shell and the first client render, then the routes.
- D-12 (mitigation): `scripts/csp.mjs` runs after `vite build` and adds a CSP `<meta>` to the shell, hashing TanStack's inline bootstrap script per build (NUL characters hashed as U+FFFD, as the browser does). Allows Cloudflare's analytics beacon. Fixed headers (X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy, HSTS) are in `public_html/.htaccess` (not in the repo). Owner decisions: keep `JWT_EXPIRY=3600`; customer sessions 7 days idle / 30 days max (GoTrue env, applied separately). httpOnly cookie sessions stay out of scope (needs a server-side auth proxy).

**Still open:** D-03 symbol cleanup (optional) and the activity log date-range filter.

**Deploy order:** run `20261206000000_qa_fixes.sql`, then deploy the front end. The edge function needs no change, because it passes `already_top` through.

**Retest:** FT-06, 07, 09, 12, 14, 16, 17, 19, 20.

---

## Findings and fixes per defect

### D-01: Manual wallet adjustment has no confirmation
**Current state**
- There are two adjustment UIs, and neither asks for confirmation:
  - `src/components/admin/ParticipantDetailDialog.jsx:90` `applyAdjustment` (Participants → Manage → Wallet actions). This is the path the tester used. **It also writes no `wallet.adjust` audit entry.**
  - `src/components/admin/AdminUsers.jsx:171` `applyAdjustment` (Users → balance). This one does log `wallet.adjust`.
- Server-side role check: **already present**. The RLS policy `wallet_transactions admin insert` (migration `20260902143712`) only lets admins insert.
- Second approver: the owner already decided **no second approval** (USD-PRICING-PLAN decisions). Out of scope unless that changes.

**Fix**
1. In both dialogs, `await confirm({...})` from `useConfirm()` (`src/components/admin/ConfirmDialog.jsx`) before inserting. Show: user name/email, Credit/Debit, amount, current balance → new balance.
2. Make the reason required. Block Apply while it is empty.
3. Add `logAdminAction("wallet.adjust", …)` to `ParticipantDetailDialog`, matching AdminUsers.
4. Optional: move both into one shared `WalletAdjustForm` so they cannot drift apart again.

### D-02: Auction creation not logged
**Current state:** `AuctionFormDialog.jsx:178-185` calls `Auction.create` / `Auction.update` with no audit call. Lifecycle transitions are logged server-side (`logLifecycle` in `handlers.ts`), but create and edit are not.

**Fix**
- After create: `logAdminAction("auction.created", { targetType: "auction", targetId: id, details: JSON.stringify({ title, entry_fee, start_price, bid_increment, duration_minutes, max_subscribers, mode }) })`.
- After edit: `auction.updated`, with the changed keys only.
- Use `targetType: "auction"` (singular) to match `logLifecycle`, so the auction's history shows everything under one target. Note that AdminAuctions currently uses `"auctions"` for delete/feature. Align those too.
- Better long-term: a DB trigger on `auctions` insert, so creation via any path is logged. Optional.

### D-03: Currency inconsistency
**Current state:** fixed by design. The platform moved to USD (commits `64f3c27`, `38bc6a1`, `a2aabf2`; `src/lib/currency.jsx` `CURRENCY_SYMBOL = "$"`). `₱` now appears only on top-up screens (`src/lib/topup.js`), where members pay in PHP. The tester saw `₱100` earlier the same day because they were looking at the pre-switch build.

**Remaining cleanup (optional)**
- `BidPanel.jsx:21` and `i18n.jsx` `common.currency: "$"` hard-code the symbol. Switch them to `useCurrency()`/`<Money>` so there is one source.
- Ask QA to retest once the USD build is deployed. On top-up screens, PHP is expected and labelled.

### D-04: Hydration error #418 on `/`, `/login`, `/register`
**Current state:** can't confirm from code. All three routes are `ssr: false` (SPA mode, `vite.config.ts` `spa.enabled`), so the mismatch must come from the prerendered **shell** (`__root.tsx` `RootShell` + `RootComponent`). Suspects:
- `RootShell` sets `data-site-theme` from the pathname (the shell is prerendered for `/`, then the client hydrates on `/login`).
- `SiteThemeLoader`, `OverlayScrollbar`, `SplashScreen` and `OnboardingScreen` read storage/window. They do so in effects, so they are probably safe, but confirm.
- Providers (`AuthProvider`, `I18nProvider`, `CurrencyProvider`) whose first render differs between server and client (language from localStorage/navigator, dates).

**Fix plan**
1. Reproduce with the dev build (`vite dev`). Dev prints the full message showing which node differs.
2. Make the first client render identical to the shell. Move browser-only reads into `useEffect`, or wrap them in a client-only boundary.
3. Retest the console on `/`, `/login` and `/register`.

### D-05: Auction published without image
**Current state:** no validation in `AuctionFormDialog.handleSave`. `src/components/ui/image.jsx` already renders `FALLBACK_IMAGE_URL` when `src` is empty, so cards are not completely blank. The fallback is a generic graphic, which the tester read as "no image".

**Fix (pick one, recommend A)**
- A. Block Save when `status` is `open`/`live` and `image_url` is empty: `toast.error("Add an image")`, then focus the image panel. Drafts can still be saved without one.
- B. Replace the generic fallback with a BidKita-branded placeholder (logo on a muted background) for auction cards.

### D-06: Activity log usability
**Current state:** `AdminActivityLogs.jsx` uses `AdminCrudTable`. The default sort is already `-created_date` (`AdminCrudTable.jsx:23`), done in Postgres via `page()`. Sorting newest-first should therefore work in the current code. If it still fails after deploy, the live build predates server pagination (`cac23c0`). There is **no date column**: `fields` has none.

**Fix**
- Add a `{ key: "created_date", label: { en: "Date" }, type: "datetime" }` field, shown first and formatted with `formatDateTime`. Check whether AdminCrudTable needs a `readOnly` flag so the "Log entry" form does not offer it.
- Add a date range filter (`gte`/`lte` are already supported by `page()`).
- Also add `source` (admin/system) as a column.
- Consider hiding "Add log entry". An audit log should not be hand-editable (`activity_logs` is `admin all`, so admins can edit or delete rows. Consider making the table append-only like the wallet ledger).

### D-07: `/auctions` requires login
**Current state:** `/auctions` is `src/routes/_app.auctions.tsx`, under the `_app` layout, whose `beforeLoad` redirects signed-out users to `/login`. The homepage (`index.tsx`) lists auctions publicly.

**Decision needed (owner):**
- A. Make `/auctions` public: move it out of `_app` (like `index.tsx`), make the loader handle `userId = null` (skip the `bidQueries.summary` and `walletQueries.balance` reads), and hide "Mine" plus the join buttons → "Sign in to join". Also check `/auction/$id`.
- B. Keep it private: change homepage "View all" links to `/login?returnTo=/auctions` and add copy saying "Sign in to browse all auctions".

Recommend A. It is better for conversion, and the data is already public-read (RLS `auctions public read`).

### D-08: Auction start rule vs page text
**Current state:** the server **intentionally** starts the round on the first join (`handlers.ts:343` comment: "A round goes live as soon as the first participant joins… no waiting for a quota"). The configured number only gates *closing* (`closeQuota`), and the timer restarts while seats are open. The copy is what's wrong: `i18n.jsx:100` `startsWhenFull: "Starts when all seats are filled"` (and `:371` "Starts when the seats fill"). These strings are used in `AuctionDetail.jsx:481,493`, `MobileAuctionDetail.jsx:416,423`, `FeaturedAuctionHero.jsx:27`, `MyAuctionsStrip.jsx:109` and `SpotlightHero.jsx:112`.

**Fix:** change the copy to match the behaviour, for example "Starts when the first participant joins · ends once the timer runs out and all {n} seats are taken". Rename the key to `startsOnFirstJoin` so nothing keeps the old meaning. The Auction Lifecycle spec / User Guide PDFs should say the same. If the owner wants "wait for full seats" instead, that is a server change in `ensureAuctionState` and needs a separate decision.

### D-09: Bid below minimum
**Current state**
- **Server rejection is in place.** `place_ascending_bid` (migration `20261205000000_wallet_user_lock.sql`) returns `tooLow` when `_amount < current_price + increment`, and the "Rejected attempts" the tester saw are these. The desktop `placeBid` (`AuctionDetail.jsx:185`) also rejects `< nextBid` with a toast.
- Why it *looked* auto-raised:
  - The sticky mobile quick-bid button (`AuctionDetail.jsx:561`) always bids `nextBid` and ignores the typed amount.
  - `MobileAuctionDetail.jsx:191,525` uses `bidAmount || nextBid`, so an empty or 0 field bids the minimum.
  - `AuctionDetail.jsx:96` resets the field to `nextBid` whenever the price changes.
  - The auto-bid effect (`:114-122`) can fire `nextBid` on its own when a max bid is set.

**Fix**
1. Mobile confirm/submit: if the typed amount is below `nextBid`, show `tooLow` with the minimum and do **not** substitute.
2. Label the quick-bid button clearly as "Bid minimum · $X". It is a separate action from the typed amount. Alternatively, hide it while the user has typed a custom amount.
3. Do not overwrite the input while the user is editing it. Only reset after a successful bid or when the field is empty.
4. Map the server `tooLow` error to a message that shows `min_next`.
5. Retest FT-19 on both desktop and mobile layouts.

### D-10: Entry fee paid on one click
**Current state:** `handleJoin` (`AuctionDetail.jsx:123`) calls `actions.join.mutateAsync()` directly. The mobile join button (`MobileAuctionDetail.jsx:411`) calls `onJoin` directly too.

**Fix:** before calling the API, open an `AlertDialog` ("Join for $10? Your balance: $200 → $190. The fee is non-refundable unless the auction is cancelled."). The admin `useConfirm` provider is admin-only, so either mount a `ConfirmProvider` at the root or use `AlertDialog` directly in the auction page.

### D-11: Outbidding yourself
**Current state:** there is no check. `place_ascending_bid` saves `prev_bidder` but never compares it to `_user_id`. The UI only avoids it for auto-bids (`AuctionDetail.jsx:116`).

**Decision needed (owner):** block, or allow? Raising your own bid has a purpose with a hidden max, but here it only pushes the price up against yourself.
- If block: in `place_ascending_bid`, `if a.highest_bidder_id = _user_id then return jsonb_build_object('ok', false, 'error', 'already_top')`. New migration, re-create the function. In the UI, disable Place bid with "You're the top bidder" while leading, and add an i18n key plus an `errorKey` mapping.
- Sealed (closest) mode is unaffected.

### D-12: Session token in localStorage
**Current state:** `src/lib/supabase.ts:49` member session `storageKey: "bidkita-auth"` uses `localStorage`. Admin uses `sessionStorage` (`:63`). There is no Content-Security-Policy anywhere (no `_headers` file, no server header). Session expiry and idle handling for staff were added in `6628920`.

**Fix (staged)**
1. Now: add a strict CSP response header at the host/cPanel level (or a `<meta http-equiv>` in `RootShell` as a fallback): `default-src 'self'`, `script-src 'self'`, and `connect-src` covering the Supabase URL and the wss realtime URL. Also set `X-Content-Type-Options` and `Referrer-Policy`.
2. Shorten the JWT expiry in GoTrue (`JWT_EXPIRY`, for example 15–30 min; refresh tokens rotate). This ties into the pending GoTrue env work in WALLET-AND-SESSION-PLAN.md.
3. Later (larger change): httpOnly cookie sessions via `@supabase/ssr` with a server endpoint. SPA mode makes this non-trivial. Track it as a separate project.

### FT-03: Server-side numeric limits
**Fix:** a migration with `CHECK` constraints on `auctions`: `entry_fee >= 0`, `start_price >= 0`, `bid_increment >= 0.01`, `duration_minutes >= 15`, `max_subscribers >= 1`, `bid_fee >= 0`. Clean existing rows first: `select … where not (…)`.

---

## Suggested order

1. **Quick, no decision needed**: D-08 copy, D-02 logging, D-01 confirm + log, D-10 join confirm, D-06 date column, D-09 client fixes, D-05 image required.
2. **Migration batch** (one SQL file): FT-03 check constraints, D-11 `already_top` (if approved).
3. **Investigate**: D-04 hydration (dev build repro).
4. **Owner decisions**: D-07 public `/auctions`, D-11 block vs allow, D-05 option A/B.
5. **Security track**: D-12 CSP + JWT expiry now; cookie sessions later.
6. **Retest**: FT-06, 07, 09, 12, 13, 14, 15, 16, 17, 19, 20 after deploy. Note that the deployed build may predate several commits, so check which build QA is testing.

## Open questions for the owner
- D-07: should `/auctions` (and `/auction/:id`) be viewable without login?
- D-11: block self-outbidding, or allow it?
- D-05: require an image, or use a branded placeholder?
- D-08: is "start on first join" the rule you want? Then we fix only the copy.
