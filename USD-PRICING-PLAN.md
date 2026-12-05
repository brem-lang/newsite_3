# USD pricing + PHP wallet top-ups

Source: `BidKita_USD_Pricing_Enhanced_Developer_Proposal-1.docx.pdf` (stage 1 only, no live FX API).

## Decisions (2026-12-05)

| # | Question | Decision |
|---|---|---|
| 1 | Existing balances / prices | **Not converted.** Every stored number is read as USD from now on. Site is still in development: auction prices are re-entered by hand in USD. |
| 2 | Top-up currencies | **Several** (PHP first). Each has its own rate (units per $1), flat fee, min and max, all in that currency. |
| 3 | Fee | Flat, per currency, taken off before conversion. |
| 4 | Rounding | **Down to the cent.** `USD = floor((paid − fee) / rate)`. Rates have up to 6 decimals. |
| 5 | Stripe | Not used. A card gateway with no currency would charge USD directly. |
| 6 | Second approval, proof upload | Not needed. |

## What changed

**Database:** `supabase/migrations/20261205020000_usd_topup_rate.sql`
- `site_settings.active_currency = 'USD'`.
- New `topup_rates` (one row per currency: `currency`, `name`, `symbol` (admin-set sign, e.g. ₱), `rate_per_usd`, `fee`, `min_amount`, `max_amount`, `enabled`, `sort_order`, `updated_by`). Public read and realtime; written only by the server. PHP is seeded closed with no rate.
- Append-only `topup_rate_history`, written by a trigger on every change.
- `payment_methods.currency` (FK to `topup_rates`). Existing manual methods are set to PHP.
- `wallet_transactions`: `currency` (USD), `paid_amount`, `paid_currency`, `fx_rate`, `fee_amount`, unique `reference_code` (`BK-XXXXXXXXXX`).
- Trigger `wallet_ledger_append_only`: amounts never change; only pending rows change status; finished rows can't be deleted. Test rows are exempt; DBA override `set local bidkita.ledger_override = 'on'`.
- Capability `fx.manage` (Admin and Super admin).

**Server:** `supabase/functions/api/handlers.ts`
- `CURRENCY = "USD"`.
- `topup`: the currency comes from the payment method (never the caller). Checks the currency is open, the min/max and the 2-decimal amount, and the `expected_rate` (refused with `topup_rate_changed` if staff changed it). Integer-maths quote; saves the paid side on the pending row; `request_id` makes double submits idempotent.
- `setTopupRate` (`fx.manage`): adds or updates one currency, validated, logged to `activity_logs`.
- `approveTopup`: activity log, plus a notification and email with paid / fee / rate / USD / reference.

**Front end**
- `src/lib/topup.js`: shared quote (same maths as the server), `useTopupRates` (realtime), `formatIn` (Intl symbols), quick amounts scaled to each currency's minimum, validation, error text.
- Member side: a shared `CurrencyPicker` (shown when more than one currency is open) on the deposit page, wallet page and mobile wallet. Payment methods, amounts, quick picks and the preview all follow the chosen currency. Amounts use the admin-set sign.
- Receipt, wallet history and approvals queue show the paid currency, rate, fee, USD and transaction ID. Pre-USD pending requests are flagged.
- Admin → **Payment methods**, redesigned: one tab per currency (sign, code, open dot, method count). Each tab shows that currency's settings card (sign, name, rate, fee, min, max, Open switch, example) and then its payment methods. "Add method" uses the tab's currency. Add currency is a dialog (saved closed). Per-currency change history. A "Card (USD)" tab appears only if a card gateway has no currency. Admin → Payments no longer has a rate card.

## Deploy order

1. Reject any old pending test top-ups (flagged "pre-USD request"). Re-enter auction prices in USD.
2. Run the migration, then deploy the `api` edge function.
3. Admin → Payment methods → PHP tab: set the rate and switch it **Open**. Add other currencies, then point payment methods at them.
4. Deploy the front end.

## Acceptance checks

- [ ] PHP 58.00, ₱5,800, no fee → $100.00; ₱25 fee → $99.56
- [ ] EUR 0.9215, €100 → $108.51
- [ ] Two currencies open → the deposit page shows the picker; methods filter by currency; amounts, quick picks and preview switch
- [ ] Closed currency or no rate → its methods are hidden; the server refuses `topup_rate_not_set`
- [ ] Change a rate after submitting → the pending request keeps its rate and credit
- [ ] Preview open, rate changed meanwhile → refused with "rate just changed"
- [ ] Double-click submit → one request; approve twice → one credit
- [ ] Reject → no credit; reason and actor logged; member notified and emailed
- [ ] Ledger, history, approvals, receipt and email agree
- [ ] No `fx.manage` → currency card read-only; a direct `topup_rates` write from the browser fails
- [ ] Editing or deleting a confirmed ledger row in SQL fails

## Out of scope / later

- Refunds paid out in PHP, and withdrawals (proposal §6). Refunds stay as USD wallet credits.
- Live FX API (stage 2, informational only).
