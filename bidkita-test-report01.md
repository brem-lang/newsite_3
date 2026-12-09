# BidKita Test Report

Date: 2026-12-08 · Tested on the live site https://bidkita.com

Auction: iPhone 17 Pro Max (Sealed numbers, selling price $500). 10 test accounts were used (testuser01–10@bidkita.test), each topped up with $1000 from the admin panel. 106 numbers were submitted in total and 11 were cancelled.

**Design note:** players' numbers are visible to everyone on purpose (confirmed by the product owner). Seeing the board and choosing to place just above the leader, or to duplicate a number to cancel it, is part of the game. This report does not treat visibility as a bug; it lists the problems that remain or that visibility makes more important.

## Executive summary (by severity)

| #   | Severity | Issue                                                                                                                                                                                                                                     | Section        |
| --- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | Critical | New registration is broken: HTTP 500 "Error sending confirmation email"                                                                                                                                                                   | 1              |
| 2   | High     | Extra numbers can be bought with no total cap (65 numbers for one player). With public numbers, a richer player can cancel every leader and place above them, so money decides the winner. Contradicts "Everyone gets the same amount"    | 10, 10d        |
| 3   | High     | UI text contradicts the design: the dialog says "Numbers are secret" and the mode is called "Sealed numbers", while all numbers are public                                                                                                | 6              |
| 4   | High     | A player holding unused bought numbers blocks the next round from opening for everyone                                                                                                                                                    | 10f            |
| 5   | High     | Simultaneous duplicates (several players copying the leader at the same instant) were not tested; with public numbers this will happen often near the end. Run the k6 script                                                              | Not tested     |
| 6   | Medium   | An extra number actually costs $15, not $5, and there is no check that the balance covers the submission fees                                                                                                                             | 8, 10          |
| 7   | Medium   | Request refund for the entry fee is shown while the auction is live                                                                                                                                                                       | 6, 8           |
| 8   | Medium   | 500.00 (equal to the selling price) is accepted; define whether the winner must be "below" or "at or below" the price                                                                                                                     | 10b            |
| 9   | Medium   | Invalid values (0, −5, 501, 1234) reach the confirm screen before being rejected; "1,234" becomes 1234 and "1e2" becomes 100                                                                                                              | 6, 9, 10c, 10e |
| 10  | Low      | Wrong messages ("cancelled" for a number that is only taken), "Top-up" instead of "Bid fee" in the wallet, "1 extra numbers", the field keeps 0, the tour's Skip loses returnTo, layout shifts on mobile, every player shows as "Test U." | several        |

**What works correctly:** admin top-ups, entry fees, no double charge on double clicks, colliding numbers are cancelled for both players (including deliberately copying the leader), out-of-range numbers are rejected server-side without a charge. Balances are correct for all 10 accounts: 890, 890, 875, 890, 565, 890, 890, 890, 890, 890.

**Top recommendations:**

1. Fix SMTP so new users can register.
2. Put a cap on extra numbers per player per round, so cancelling the leader stays a strategy and not a matter of budget.
3. Rewrite the rules text to say clearly that numbers are public and that copying a number cancels it for both players.
4. Run the concurrency test before launch.

## 1. Critical: registration does not work

- **Steps:** `/register`, fill in name, country (Jordan), phone, email `bidtest01@example.com` and password, then Create account.
- **Result:** a red "Error sending confirmation email" message and no account is created.
- **Request:** `POST https://bidkita.com/auth/v1/signup?redirect_to=https://bidkita.com/` returns **HTTP 500**.
- **Response:** `{"code":"unexpected_failure","message":"Error sending confirmation email"}`
- **Likely cause:** SMTP in Supabase Auth is not working (wrong credentials, the default SMTP rate limit, or the domain/sender being rejected). Also check whether it fails with real email addresses.
- **Impact:** no new user can sign up if the error is general.
- **Suggestion:** check Supabase → Auth logs, configure a custom SMTP (Resend, SendGrid or Mailgun), and show a clear localized message instead of the raw error.

## 2. Skip button in the intro tour

- On `/register`, Skip navigates to the home page `/` instead of staying on registration.
- Same on `/login` with `returnTo` set to the auction page: after Skip the page jumped to `/` and the auction link was lost.
- The tour appears again on every visit to the login page, so Skip is not remembered.

## 3. Inconsistent data for the featured auction on the home page

- The featured auction card (Iphone 18 Duo) shows **Current price $0.00** and **Seats 0/10**, while the stats bar below shows **Top bid $12000**. The numbers should come from one source.

## 4. Auction page not available to visitors

- `/auction/...` redirects straight to `/login`, so visitors cannot see auction details before signing up (may be intended, but it hurts conversion).

## 5. Admin panel: balance top-ups

- +$1000 was added to each account via Users → Adjust balance. All succeeded ("Balance updated") with no console errors.
- On mobile, user names disappear from list rows once the action buttons open and only the first letter shows. The confirmation dialog shows the name correctly.

## 6. Bidding: testuser01

**Works:** clear join dialog (Wallet $1000 to $990); 0 and 501 rejected by the server; 123.456 is rounded to 123.46 before confirming; Submit is disabled after 10 numbers; balance 890 and rejected attempts are not charged. The Leaderboard shows numbers, gaps and "Show all bids" as intended.

**Issues:**

1. **Text contradicts the design:** the bid dialog says "Numbers are secret — if two people pick the same number it is cancelled for everyone", and the mode is named "Sealed numbers", while the Leaderboard says "all numbers visible". New players will feel misled. Suggest renaming the mode and stating that numbers are public.
2. **Wrong message for an own duplicate:** 123.46 was already taken by the same user, but the message says "That number is cancelled" and the Cancelled counter stayed at 0. Better: "You already picked this number".
3. **Validation after the confirm screen:** 0 and 501 reach Confirm bid and are only then rejected. Better to block them in the field.
4. **Contradictory text:** "Bid increment $1" while the dialog says "Allowed step: $0.01".
5. **"Free numbers" that cost money:** "10 free numbers" while each number costs $10.
6. **Bid now stays active** after all numbers are used and opens a dialog with a disabled button.
7. **Wallet history:** number fees (−$10) are labelled **"Top-up"** instead of "Bid fee", and a **"Request refund"** button sits next to the entry fee while the auction is live.

## 7. Bidding: testuser02

- testuser02 sees testuser01's numbers on the Leaderboard and in "Show all bids" (as designed). Visitors who have not joined cannot see the Leaderboard.
- **Collision works:** submitting 499.99 cancelled it for both players and Cancelled = 1.
- The cancelled number was still charged $10. If intended, it should be stated clearly in the rules.
- The field was prefilled with **0** from the previous user's session in the same browser; state should be cleared on logout.
- "10 streak" is unclear, and every account shows as "Test U.", so players cannot tell each other apart on a public board.

## 8. Bidding: testuser03

- Double click on "Pay $10 and join" and on "Confirm bid": no double charge.
- A second collision (480) was cancelled for both players.
- **An extra number costs $15:** "Buy 1 for $5.00" plus the $10 submission fee. Balance 875 is arithmetically correct but misleading.
- "You bought 1 extra numbers" is a grammar error. Enter in the field does not submit.
- **Request refund during the auction:** the request was not sent during testing. Make sure the server rejects refunds before the auction ends, or hide the button.

## 9. Bidding: testuser04

- −5 is rejected by the server but reaches the confirm screen showing "USD -5.00".
- Collision with a bought number (493) was cancelled for both players.
- Balance 890.
- **Timer speeds up:** the bid dialog explains that "the timer shortens as the pool of free numbers shrinks", so this is intended, but it should be explained next to the timer itself.
- **Layout shift:** the row of participant avatars pushes Bid now down, causing mis-taps on the bottom navigation on mobile.

## 10. Bidding: testuser05 (buying more than 10)

- Buying is allowed before the free numbers are used, contrary to "Once your free numbers are used you can buy more".
- **The UI limits each purchase to 50, but there is no total cap:** bought 5 then 50, for 65 numbers in total.
- **Why this matters more with public numbers:** a player with 65 numbers can cancel every leader by copying their number and still have plenty left to place above them. The other players have 10. "Everyone gets the same amount of numbers" is not true in practice.
- No check that the balance covers the submission fee ($10 per number), so a user may pay for numbers they cannot use.
- 15 numbers submitted, counter 15/65. Balance 565 is correct (1000 − 10 entry − 25 − 250 for 55 numbers − 150 for 15 submissions).

## 10b. Bidding: testuser06 (edge cases)

- **500.00 (equal to the selling price) is accepted** while the text says "closest under the price wins".
- **499.996 is rounded to 500.00** and then rejected with "That number is cancelled. The closest free number is $499.89". The rounding should be shown before submitting, and "cancelled" is the wrong word for a number that is only taken.
- The rejected number was not charged. Accepted: 500, 499.89, 499.88, 488, 478, 468, 458, 448, 438, 428. Balance 890.

## 10c. Bidding: testuser07 (collisions)

- **0.01** was already taken, so it was cancelled for everyone and $10 was charged.
- **1e2 is accepted** and read as $100. Better to block the letter e.
- **480 (already cancelled)** was rejected without a charge, with a helpful "Try $479.99 instead" button.
- **250, 300, 350, 400** were already taken, so they were cancelled for everyone and $10 was charged for each. Result: 5 live numbers out of 10 paid (100, 123.45, 234.57, 345.67, 456.78).
- Balance 890.

## 10d. Bidding: testuser08 (cancelling the leader)

- Before bidding, the Leaderboard showed: 500.00, 499.98, 499.96, 499.94, 498.00.
- testuser08 deliberately submitted **500** and **499.98** and got "already taken — it is now cancelled for everyone". Both leaders dropped off and the new leader became 499.97. This works as designed.
- The board shows each player's best number, so when it is cancelled their next number appears (499.89).
- Combined with unlimited extra numbers (section 10), this move costs only $10 per leader for a well-funded player, which is the main balance risk.
- 333.33 was taken. 7 live numbers out of 10 (111.11, 222.22, 444.44, 157.31, 268.42, 379.53, 412.64). Balance 890.

## 10e. Bidding: testuser09

- **"1,234"** became 1234 (the comma was stripped) and the confirm screen showed **$1234.00**; the server then rejected it with "Number must be above 0 and at most the selling price." without a charge.
- 10 numbers accepted with no collisions. Balance 890.

## 10f. Bidding: testuser10 (seats full)

- Joined successfully and seats reached **10/10**. 10 numbers accepted. Balance 890.
- **The next round did not open:** the text says it opens once all participants have used their numbers. Every player used their free numbers, but testuser05 still holds 50 bought numbers, so it seems **one player can freeze the next round for everyone**. Suggest counting only free numbers, or adding a round time limit.
- The avatar row shows "Te Te Te +5" (8) while seats are 10/10.

## 11. General note

- Error messages are in English only and use technical wording.
