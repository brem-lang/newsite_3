# USD pricing + PHP wallet top-ups

Source: `BidKita_USD_Pricing_Enhanced_Developer_Proposal-1.docx.pdf` (stage 1 only, no live FX API).

## Decisions (2026-12-05)

| # | Question | Decision |
|---|---|---|
| 1 | Existing balances / prices | **Not converted.** Every stored number is read as USD from now on. Site is still in development: auction prices are re-entered by hand in USD. |
| 2 | Top-up fee | **Flat PHP fee**, admin-set, taken off before conversion. |
| 3 | Rounding | **Down to the cent** (never over-credit). `USD = floor((PHP − fee) / rate)` |
| 4 | Min / max | Defaults ₱500 / ₱100,000, admin-editable. Fee must be below the minimum. |
| 5 | Stripe | Not used. The code path stays and would charge the USD credit in USD. |
| 6 | Second approval, proof upload | Not needed. |

## What changed

**Database:** `supabase/migrations/20261205020000_usd_topup_rate.sql`
- `site_settings`: `active_currency = 'USD'`, plus `topup_rate_php_per_usd`, `topup_fee_php`, `topup_min_php`, `topup_max_php`, `topup_rate_updated_at/by`. Check constraints on the values.
- Trigger `guard_topup_rate`: these columns can only be changed by the server action (a staff browser session gets an error). Every change is written to the new append-only `topup_rate_history` table.
- `wallet_transactions`: `currency` (default USD), `paid_amount`, `paid_currency`, `fx_rate`, `fee_amount`, unique `reference_code` (`BK-XXXXXXXXXX`, backfilled on every row).
- Trigger `wallet_ledger_append_only`: amounts never change; only a pending row can change status; confirmed/failed rows can't be deleted. Test-mode rows are exempt. DBA override: `set local bidkita.ledger_override = 'on'`.
- New capability `fx.manage` (Admin and Super admin) for changing the rate.

**Server:** `supabase/functions/api/handlers.ts`
- `CURRENCY = "USD"`. Winner notification text uses `$`.
- `topup`: takes `php_amount` (old clients' `amount` is treated as PHP). Checks the rate is set, the min/max and 2-decimal amounts. Rejects with `topup_rate_changed` if the rate changed after the member's preview. Calculates the credit with integer maths and saves PHP paid, rate, fee and USD credit on the pending row. `request_id` makes double submits idempotent.
- New `setTopupRate` (requires `fx.manage`): validates, updates the settings, writes `activity_logs`.
- `approveTopup`: writes `activity_logs`. The notification and a new email show PHP paid / fee / rate / USD credited / reference.

**Front end**
- `src/lib/currency.jsx` → USD/$. i18n `$` labels. Remaining ₱ fallbacks and peso icons → $.
- `src/lib/topup.js`: the shared quote (same maths as the server), config hook, validation, error text.
- `TopupQuote` preview on Deposit, desktop Wallet and MobileWallet. Amounts are entered in ₱.
- Wallet history shows the PHP paid. The receipt (dialog and print) shows PHP paid, fee, rate, USD credited, status and transaction ID. Print output is now HTML-escaped.
- Admin → Payments: new **PHP top-up rate** card (read-only without `fx.manage`; confirm dialog; recent changes). The approvals queue shows PHP → USD, rate, fee and transaction ID, and flags **pre-USD requests**.

## Deploy order

1. Reject any old pending test top-ups (flagged "pre-USD request"); approving one would credit its PHP number as dollars. Then re-enter auction prices in USD.
2. Run the migration SQL.
3. Deploy the `api` edge function.
4. **Set the rate right away** (Admin → Payments → PHP top-up rate). Until then members see "Top-ups are temporarily unavailable".
5. Deploy the front end.

## Acceptance checks (proposal §9)

- [ ] Rate 58.00, ₱5,800, no fee → preview and credit $100.00
- [ ] Rate 58.00, ₱5,800, ₱25 fee → $99.56
- [ ] Submit a request, change the rate → the pending request keeps its rate and credit
- [ ] Preview open, rate changed meanwhile → submit is refused with "rate just changed"
- [ ] Double-click submit → one pending request
- [ ] Approve twice (two tabs) → one credit
- [ ] Reject with a reason → no credit; reason, actor and time in the activity log; member notified and emailed
- [ ] Ledger, member history, admin queue, receipt and email show the same figures and transaction ID
- [ ] Staff without `fx.manage` see the rate card read-only; a direct `site_settings` update of the rate from the browser fails
- [ ] Amounts below the minimum, above the maximum, not above the fee, or with 3 decimals are refused (browser and server)
- [ ] `update wallet_transactions set amount = …` on a confirmed row fails; deleting it fails

## Out of scope / later

- Refunds paid out in PHP, and withdrawals (proposal §6). Refunds stay as USD wallet credits.
- Live FX API (stage 2, informational only).
