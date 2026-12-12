# Closest to Price: plan

Status: built 13 Dec 2026, uncommitted, not deployed, not browser-tested. Decisions taken: market price shown and required above the selling price; mode renamed to "Closest to Price".

## The new rule

The auction mode stays `closest` in the database. Only the winning rule and the payment change.

- Players pick numbers from **$0.01 to one cent under the selling price**. For a $1,000 iPhone that's $0.01 to $999.99.
- When the clock ends, the **highest unique number** wins: the one closest to the price.
  - A number picked by two or more players is cancelled (burned) for everyone who picked it.
  - So if $999.99 is burned, $999.98 is checked next, then $999.97, and so on down to $0.01.
- **The winner pays the selling price**, not their number. For the iPhone that's $1,000. Their number only decides who wins.
- If no unique number exists, there's no winner and every fee is refunded (unchanged).

Example, iPhone, selling price $1,000:

| Number | Picked by | Status |
|---|---|---|
| $999.99 | Ana, Ben | Cancelled |
| $999.98 | Carl, Dina, Eli | Cancelled |
| $999.97 | Fe | **Unique: Fe wins and pays $1,000** |
| $999.50 | Gio | Unique (runner-up) |

## What "going back" means

Before commit `a03c4f1` (9 Dec 2026), this mode was "closest to the price". Reverting that commit would also undo work the owner still wants, so the plan is a targeted change.

| Item | Before 9 Dec | Now (Open Numbers) | After this plan |
|---|---|---|---|
| Winner | Highest unique number ≤ price | Lowest unique number | **Highest unique number < price** |
| Winner pays | Their number | Their number | **The selling price** |
| No unique number | Fell back to a burned number, so a round always had a winner | Full refund | Full refund (keep) |
| "Last unique number" guard (refused a bid that would burn the last unique number) | Yes | Removed | Stay removed: the refund covers this case |
| Lockstep "next number unlocks" | Yes | Removed | Stay removed |
| Early end when the pool fills | Yes | Removed | Stay removed (fixed end time) |
| Free numbers, paid extras, extra cap | Partly | Yes | Keep |
| Participation limits, cooldown, daily cap | No | Yes | Keep |
| Email verification + IP flags | No | Yes | Keep |
| Highest allowed number | Equal to the price was allowed | Price − $0.01 | Keep price − $0.01 |
| Name shown to players | "Closest to the price" | "Open Numbers" | Decision below |

The 15% price band from `BidKita-Open-Numbers-Plan.pdf` is no longer needed. The winner always pays the full price, so a low winning number can't lose money.

## Decisions needed

1. **Make sure winning is worth it.** The winner pays the full selling price, plus the fees they already paid. If the selling price equals the normal shop price, winning gives the winner nothing: they could have bought the iPhone in a shop for $1,000 without paying any fees. Players would feel cheated once they noticed.
   Recommendation: set the selling price clearly below the honest market price and show both (for example "Market price $1,199 · Win it for $1,000"). Alternative: count the winner's own fees toward the price.
2. **Name.** Rename "Open Numbers" back to "Closest to Price"? Recommendation: yes, the name then explains the rule.
3. **Rounds already played under the lowest-unique rule.** Leave them as they are. The new rule applies to new rounds only.
4. **Legal.** Players still pay fees for a chance to buy at a discount. Keep the PH legal check before public launch.

## Work

### 1. Database migration: `20261216000000_closest_to_price.sql`
- `open_numbers_winner`: order by `amount desc, created_date asc`, so the highest unique valid number below the price wins. The function name stays, so callers don't change.
- No change to `place_closest_bid(s)`, the burn logic, fees, refunds or limits.
- `target_price` is already locked while a round is live (`guard_auction_writes`), so the price the winner pays can't move during a round.

### 2. Edge function (`supabase/functions/api/handlers.ts`)
- `settleAuction`: for `closest`, create the `winner_payments` row for `target_price`, not the winning number. Keep `current_price` set to the winning number, so results screens can show it.
- Win notification and email: "Your number $999.97 was the highest unique number. Pay the selling price of $1,000.00 here: /pay/…".
- `findRunnerUp`: take the next-highest **unique, not cancelled** number below the price. Remove the fallback to burned numbers. The runner-up also pays `target_price`.
- `voidWin`: set the runner-up's payment to `target_price` and keep the winning number for display.
- `testmode.ts`: expect the winner charge to equal `target_price`.
- `auctionFreeNumber` (the "suggest a free number" helper) needs no change: it already searches around the player's number.

### 3. Front end: leader and ranking logic (lowest → highest)
- `src/lib/leaderboard.js:24`: the leader is the highest valid number below the price.
- `src/lib/auction.js:136, 206, 284`: the player's best is their highest valid number.
- `src/lib/participantFile.js:107`, `src/pages/AuctionResults.jsx:54`, `src/pages/Auctions.jsx:66`, `src/pages/Dashboard.jsx:58`: same change.
- `src/components/admin/LiveAuctionMonitor.jsx:87, 248, 257` and `AdminLive.jsx:279`: "Highest unique number".

### 4. Front end: copy and payment
- `SealedBidPanel.jsx`: rule text, plus a line in the confirm dialog: "If you win, you pay the selling price ($1,000.00), not your number."
- `OnboardingScreen.jsx`, `src/lib/i18n.jsx`, the terms in `src/lib/legal.js:40`, `AuctionFormDialog.jsx:447` summary.
- Auction page: show the selling price ("Win it for $1,000") and, if decision 1 is accepted, the market price.
- `/pay` page: "Winning number $999.97 · You pay $1,000.00", plus the payment deadline.
- If decision 2 is accepted: rename "Open Numbers" to "Closest to Price" everywhere.

### 5. Tests
- SQL: two numbers burned at the top, so the next unique one below wins. All burned means no winner and a full refund. Equal amounts can't both be unique.
- Edge: the payment equals `target_price`. Voiding a win promotes the next-highest unique number and skips cancelled ones.
- Browser: one full round with 3 test accounts, from join to pay link to the paid state to delivery.

### 6. Deploy order
Migration → `api` edge function → front end. Deploy the earlier pending migrations first (Open Numbers rules, participation limits, refund guard).

## Gameplay effects to expect
- Most picks will cluster just under the price, so the top numbers burn quickly. Expect more paid extras per player, which means more fee income, as long as the cancelled-fee rule is shown at purchase.
- Live numbers are public (owner decision), so a player can deliberately burn the current leader by picking the same number. This costs them that number too. The participation limits and cooldown keep it in check.
- Profit per won round = selling price − item cost + all fees. Rounds that don't fill, or have no unique number, are refunded in full.
