# Top-up proof of payment (image attachments) — plan

Status (2026-12-18): **BUILT, uncommitted, not deployed, not browser-tested.** Front-end build passes;
edge function not type-checked (no Deno on this machine).

> The USD top-up work (USD-PRICING-PLAN.md, 2026-12-05) had decided "no proof upload".
> This reverses that at the user's request.

## Decisions (user, 2026-12-18)

1. Proof is **required** for every manual top-up. No per-method switch, no "approve without proof".
2. Proofs are kept **180 days** (from the request date), then the files are deleted.
3. Members **cannot attach proof later**: it's attached when they submit.
4. The approver (finance) must **also upload a screenshot of the payment received** to approve.
   Rejecting needs no image.

## What it does

- Member (Deposit step 3, Wallet desktop form, MobileWallet form): after the payment instructions,
  "Add screenshot". The image uploads as soon as it is picked; Submit stays disabled until it's done.
  Card (USD Stripe) top-ups don't ask for one (`needsProof()` in src/lib/topup.js).
- Staff (Admin → Payments → Pending approvals): list shows a paperclip, or "No proof". Approve opens
  the details dialog (now `lg`, two columns): request details + duplicate warnings on the left,
  member's screenshot (click = full size) and the "Screenshot of the payment you received" upload on
  the right. Approve is enabled only when both images are there, then the usual confirm.
  Reject dialog has a one-click "Proof unreadable or doesn't match the payment" reason.

## Security

- Private bucket `topup-proofs` (2 MB, jpeg/png/webp only) with **no storage policies**: only the
  service role (api edge function) can read or write it.
- Uploads use **server-issued signed upload URLs** for a path the server picks:
  member `{user_id}/{uuid}.{ext}`, staff `staff/{transaction_id}/{uuid}.{ext}`. No overwrite (upsert off).
- Viewing uses **5-minute signed URLs**, only for staff with `payments.approve`; every view writes a
  `topup_proof_viewed` admin log row.
- On submit / approve the server re-downloads the file and checks: path pattern belongs to the caller /
  transaction, ≤ 2 MB, **magic bytes** are JPEG/PNG/WebP (a fake file is deleted), then stores its SHA-256.
- Unique indexes: one upload can't be attached to two requests.
- Ledger trigger: proof columns can only be filled while the row is pending and only from NULL;
  after approval/rejection neither image can be swapped.
- Rate limits: 10 uploads per hour per folder (member or transaction); max 3 pending top-ups per member.
- Fraud hints for staff: same screenshot hash or same reference on other top-ups → red warning.
- Browser re-encodes to WebP/JPEG (max 1600px) → EXIF/GPS stripped.

## Efficiency

- Browser → storage directly (the edge function never streams uploads); typical file 150–300 KB.
- Admin list makes no image requests; signed links are fetched only when a dialog opens
  (query key `adminKeys.topupProof(id)`, staleTime 4 min < 5 min expiry; kept out of the `payments`
  prefix so approving doesn't refetch them and log extra views).
- Cleanup runs from the auction tick once an hour (minute 7): uploads never attached after 24 h, and
  both images of decided requests older than 180 days (`proofs_purged_at` set; paths + hashes kept
  for audit). Deleted test-data top-ups leave orphan files that this same sweep removes.

## Files

- `supabase/migrations/20261227000000_topup_proofs.sql` — bucket, columns, indexes, ledger trigger,
  `topup_proof_cleanup_candidates()` (service role only)
- `supabase/functions/api/handlers.ts` — `topupProofUploadUrl` (member), `topupReceiptUploadUrl` +
  `topupProofUrl` (staff, `payments.approve`), `topup` requires `proof_path`, `approveTopup` requires
  `received_proof_path`, `cleanupTopupProofs` in `finalizeAuctions`
- `src/lib/proofImage.js` — compress, signed upload, error texts
- `src/components/wallet/ProofUpload.jsx` — `useProofUpload()` hook + upload box
- `src/pages/Deposit.jsx`, `src/pages/Wallet.jsx`, `src/components/wallet/MobileWallet.jsx`
- `src/components/admin/AdminTopupApprovals.jsx`
- `src/lib/topup.js` (`needsProof`, proof errors), `src/lib/i18n.jsx` (`t.proof`, `t.admin.approvals.*`),
  `src/lib/queries/keys.js` (`topupProof`)

## Deploy order

1. **Before deploying:** reject (or clear) any pending manual top-ups. Requests made without a proof
   can only be rejected afterwards (decision 1).
2. Run migration `20261227000000_topup_proofs.sql`.
3. Deploy the `api` edge function.
4. Deploy the front end. (Old cached clients get `proof_required` until they reload.)
5. Self-hosted storage must support signed upload URLs (storage-api ≥ v0.40). Check once after deploy.

## Acceptance checklist

- [ ] Manual top-up can't be submitted without a screenshot (button disabled; API returns `proof_required`)
- [ ] Card (USD Stripe) top-up doesn't ask for a screenshot
- [ ] 10 MB phone photo uploads as < 500 KB, EXIF/GPS gone; iPhone HEIC works in Safari
- [ ] Renamed `.html`/`.svg` as `.jpg` is rejected (`proof_invalid`)
- [ ] Opening `…/storage/v1/object/topup-proofs/...` without a token fails; a signed link stops working after 5 min
- [ ] Staff without `payments.approve` get 403 from `topupProofUrl` / `topupReceiptUploadUrl`
- [ ] Approve is disabled until the received-payment screenshot is uploaded; API refuses without it
- [ ] Same screenshot on two top-ups → duplicate warning in the dialog; same reference → warning
- [ ] Double-click Submit → one request
- [ ] After approve/reject, updating `proof_path` / `received_proof_path` in SQL raises `ledger_append_only`
- [ ] 4th pending top-up → "You already have 3 top-ups waiting…"
- [ ] Admin list loads no images until a dialog is opened
- [ ] Orphan upload removed after 24 h; proofs older than 180 days removed and `proofs_purged_at` set
