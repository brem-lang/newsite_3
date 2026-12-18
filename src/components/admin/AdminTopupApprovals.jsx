import React, { useState } from "react";
import { AlertTriangle, Copy, ExternalLink, Eye, ImageOff, Minus, Paperclip, Plus } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { adminKeys } from "@/lib/queries/keys";
import { useAdminUsersByIds, warmAdmin, warmLabels, isLabelLoading } from "@/lib/queries/admin";
import LabelPlaceholder from "@/components/admin/LabelPlaceholder";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogForm, DialogDescription } from "@/components/ui/dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { formatIn, formatRate, useTopupRates } from "@/lib/topup";
import { isProofError, proofErrorText } from "@/lib/proofImage";
import ProofUpload, { useProofUpload } from "@/components/wallet/ProofUpload";

import { formatMoney } from "@/lib/currency";
const NONE = [];

/** Every top-up waiting for staff. */
const pendingQuery = () => ({
  queryKey: [...adminKeys.paymentsAll(), "pendingTopups"],
  queryFn: async () =>
    (await base44.entities.WalletTransaction.filter({ status: "pending", type: "topup" }, "-created_date", 200)) || [],
  staleTime: 15_000,
});

/**
 * Signed links to a request's images (valid 5 min on the server). Only fetched
 * when a details dialog opens, never for the list; refetched before they expire.
 */
export const proofQuery = (txnId) => ({
  queryKey: adminKeys.topupProof(txnId),
  queryFn: async () => {
    const res = await base44.functions.invoke("topupProofUrl", { transaction_id: txnId });
    if (res.data?.error) throw new Error(res.data.error);
    return res.data;
  },
  staleTime: 240_000,
  gcTime: 240_000,
  retry: 1,
});

/** For the Payments route loader: the queue and its members' details, before the panel opens. */
export const prefetchTopups = async (qc) => {
  const [pending] = await warmAdmin(qc, pendingQuery());
  await warmLabels(qc, pending, { users: ["user_id"], userFields: "*" });
};

function timeAgo(value) {
  const ms = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "";
  const min = Math.round(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} day${d === 1 ? "" : "s"} ago`;
}

/** One proof image: skeleton while the link loads, click to open full size. */
export function ProofImage({ title, url, loading, failed, missingText }) {
  const { t } = useI18n();
  const a = t.admin.approvals;
  return (
    <div className="space-y-1.5 min-w-0">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium text-muted-foreground">{title}</p>
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-[11px] font-medium text-primary hover:underline">
            <ExternalLink className="h-3 w-3" />{a.openFull}
          </a>
        ) : null}
      </div>
      {loading ? (
        <Skeleton className="h-56 w-full rounded-xl" />
      ) : url ? (
        <a href={url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-xl border border-border bg-muted/40">
          <img src={url} alt={title} className="mx-auto max-h-72 w-full object-contain" referrerPolicy="no-referrer" />
        </a>
      ) : (
        <div className="flex h-28 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border text-xs text-muted-foreground">
          <ImageOff className="h-4 w-4" />
          {failed ? a.proofError : missingText}
        </div>
      )}
    </div>
  );
}

/**
 * Body of the details dialog for one request. Keyed by the request id, so the
 * staff upload starts fresh for every request.
 */
function TopupReview({ txn, user, name, isPhp, paidText, money, busy, onApprove, onReject, onCopy }) {
  const { t } = useI18n();
  const a = t.admin.approvals;
  const proofs = useQuery(proofQuery(txn.id));
  const receipt = useProofUpload("topupReceiptUploadUrl", { transaction_id: txn.id });
  const hasMemberProof = !!txn.proof_path;
  const info = proofs.data || {};
  const codes = (rows) => rows.map((r) => r.reference_code || r.id.slice(0, 8)).join(", ");

  const details = [
    ...(isPhp
      ? [
          { label: a.phpPaid.replace("{currency}", txn.paid_currency), value: paidText(txn) },
          { label: a.fee, value: Number(txn.fee_amount) > 0 ? formatIn(txn.fee_amount, txn.paid_currency) : "—" },
          { label: a.rate, value: formatRate(txn.fx_rate, txn.paid_currency) },
        ]
      : []),
    { label: a.refCode, value: txn.reference_code, copy: true },
    { label: a.method, value: txn.description || txn.provider },
    { label: a.reference, value: txn.reference, copy: true },
    { label: a.phone, value: user?.phone, copy: true },
    { label: a.email, value: user?.email, copy: true },
  ];

  return (
    <>
      <DialogHeader>
        <DialogTitle>{a.detailsTitle}</DialogTitle>
        <DialogDescription>{name}</DialogDescription>
      </DialogHeader>

      <div className="grid gap-5 md:grid-cols-2">
        {/* Request */}
        <div className="space-y-4 min-w-0">
          <div className="flex items-baseline justify-between gap-3 rounded-xl bg-muted/50 px-4 py-3">
            <span className="text-sm text-muted-foreground">{isPhp ? a.credit : a.amount}</span>
            <span className="font-heading text-2xl font-extrabold">{money(txn.amount)}</span>
          </div>

          {!isPhp ? (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive">{a.legacy}</p>
          ) : null}

          {info.duplicate_image?.length || info.duplicate_reference?.length ? (
            <div className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive">
              {info.duplicate_image?.length ? (
                <p className="flex gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {a.dupImage.replace("{count}", info.duplicate_image.length).replace("{codes}", codes(info.duplicate_image))}</p>
              ) : null}
              {info.duplicate_reference?.length ? (
                <p className="flex gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {a.dupRef.replace("{count}", info.duplicate_reference.length).replace("{codes}", codes(info.duplicate_reference))}</p>
              ) : null}
            </div>
          ) : null}

          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            {details.map((d) => (
              <div key={d.label} className="min-w-0">
                <dt className="text-[11px] text-muted-foreground">{d.label}</dt>
                <dd className="flex items-center gap-1 min-w-0">
                  <span className={cn("truncate font-medium", !d.value && "font-normal text-muted-foreground")} dir={d.copy ? "ltr" : undefined}>
                    {d.value || "—"}
                  </span>
                  {d.copy && d.value ? (
                    <button type="button" onClick={() => onCopy(d.value)} className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground" aria-label={`${a.copy} ${d.label}`}>
                      <Copy className="w-3 h-3" />
                    </button>
                  ) : null}
                </dd>
              </div>
            ))}
            <div className="col-span-2">
              <dt className="text-[11px] text-muted-foreground">{a.submitted}</dt>
              <dd className="font-medium">
                {new Date(txn.created_date).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} · {timeAgo(txn.created_date)}
              </dd>
            </div>
          </dl>
        </div>

        {/* Images: the member's proof, then staff's screenshot of the payment received. */}
        <div className="space-y-4 min-w-0">
          <ProofImage
            title={a.memberProof}
            url={info.proof_url}
            loading={hasMemberProof && proofs.isPending}
            failed={hasMemberProof && (proofs.isError || (proofs.isSuccess && !info.proof_url))}
            missingText={info.purged ? a.purged : a.noProofLong}
          />
          {hasMemberProof ? (
            <ProofUpload proof={receipt} label={a.receivedLabel} hint={a.receivedHint} id={`receipt-${txn.id}`} compact />
          ) : (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive">{a.memberProofMissing}</p>
          )}
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" className="gap-1" disabled={busy} onClick={onReject}>
          <Minus className="w-3.5 h-3.5" />{t.admin.payments.reject}
        </Button>
        <Button
          type="button"
          className="gap-1"
          disabled={busy || !hasMemberProof || !receipt.ready}
          title={!hasMemberProof ? a.memberProofMissing : !receipt.ready ? a.receivedRequired : undefined}
          onClick={() => onApprove(receipt.path)}
        >
          <Plus className="w-3.5 h-3.5" />{t.admin.payments.approve}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Admin → Payments: the top-up approvals queue. One compact row per request
 * (the list scrolls on its own past a few rows). Approving happens in the
 * details dialog: staff check the member's payment screenshot and upload their
 * own screenshot of the payment received, then confirm. Reject asks for an
 * optional reason, which the member is told.
 * `linked` is a waiting request opened from its address (?txn=…), if any.
 */
export default function AdminTopupApprovals({ linked = null, onCloseLinked }) {
  const { t } = useI18n();
  const a = t.admin.approvals;
  const qc = useQueryClient();
  const askConfirm = useConfirm();
  const { data: pending = NONE } = useQuery(pendingQuery());
  useTopupRates(); // admin-set currency signs for the paid side
  const users = useAdminUsersByIds([...pending, ...(linked ? [linked] : [])].map((x) => x.user_id), "*");
  const [deciding, setDeciding] = useState("");
  const [viewing, setViewing] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState("");
  const closeView = () => {
    setViewing(null);
    onCloseLinked?.();
  };

  const money = (v) => formatMoney(Math.abs(Number(v || 0)));
  const nameOf = (x) => {
    const u = users[x.user_id];
    return u ? u.full_name || u.email : `…${x.user_id?.slice(-4)}`;
  };

  const decide = async (txn, decision, extra = {}) => {
    setDeciding(txn.id);
    try {
      const res = await base44.functions.invoke("approveTopup", { transaction_id: txn.id, decision, ...extra });
      const err = res.data?.error;
      if (err) { toast.error(isProofError(err) ? proofErrorText(err, t) : err); return false; }
      toast.success(decision === "approve" ? t.admin.payments.approvedTx : t.admin.payments.rejectedTx);
      qc.invalidateQueries({ queryKey: adminKeys.paymentsAll() });
      qc.removeQueries({ queryKey: adminKeys.topupProof(txn.id) });
      return true;
    } catch (e) {
      toast.error(e.message || "Error");
      return false;
    } finally {
      setDeciding("");
    }
  };

  // Requests made since the switch to USD carry the paid side (currency, rate, fee).
  const isPhp = (x) => !!x?.paid_currency && x.paid_currency !== "USD";
  const paidText = (x) => formatIn(x.paid_amount, x.paid_currency);

  const approve = async (txn, receivedPath) => {
    const description = isPhp(txn)
      ? a.approveTextPhp
          .replace("{php}", paidText(txn))
          .replace("{name}", nameOf(txn))
          .replace("{amount}", money(txn.amount))
          .replace("{rate}", formatRate(txn.fx_rate, txn.paid_currency))
      : a.approveText.replace("{amount}", money(txn.amount)).replace("{name}", nameOf(txn));
    const ok = await askConfirm({
      title: a.approveTitle,
      description,
      confirmLabel: t.admin.payments.approve,
    });
    if (ok && (await decide(txn, "approve", { received_proof_path: receivedPath }))) closeView();
  };

  const openReject = (txn) => {
    closeView();
    setRejecting(txn);
    setReason("");
  };

  const confirmReject = async () => {
    if (!rejecting) return;
    if (await decide(rejecting, "reject", { reason: reason.trim() })) setRejecting(null);
  };

  const copy = async (value) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(a.copied);
    } catch {
      toast.error("Error");
    }
  };

  const opened = viewing || linked;
  const view = opened ? pending.find((x) => x.id === opened.id) || opened : null;
  if (!pending.length && !view && !rejecting) return null;

  return (
    <div className="rounded-2xl border border-warning/40 bg-warning/5 p-4 space-y-2">
      <h3 className="font-heading text-base font-semibold flex items-center gap-2 text-warning">
        {t.admin.payments.approvals}
        <span className="text-xs font-normal px-2 py-0.5 rounded-full bg-warning/20 text-warning">{pending.length}</span>
      </h3>

      {/* Fixed height: past ~5 rows the list scrolls instead of pushing the page down. */}
      <div className="max-h-[17rem] overflow-y-auto -mx-1 px-1 divide-y divide-warning/15">
        {pending.map((x) => {
          const busy = deciding === x.id;
          return (
            <div key={x.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium text-sm truncate">{isLabelLoading(users, x.user_id) ? <LabelPlaceholder /> : nameOf(x)}</p>
                <p className="text-xs text-muted-foreground truncate">
                  {x.proof_path ? (
                    <Paperclip className="me-1 inline h-3 w-3 align-[-2px]" aria-label={a.memberProof} />
                  ) : (
                    <span className="me-1 font-semibold text-destructive">{a.noProof} ·</span>
                  )}
                  {isPhp(x) ? `${paidText(x)} → ` : ""}{money(x.amount)} · {x.reference || "—"} · {timeAgo(x.created_date)}
                  {!isPhp(x) ? <span className="ms-1 font-semibold text-destructive">· {a.legacyShort}</span> : null}
                </p>
              </div>
              <div className="flex gap-1.5 shrink-0">
                <Button size="sm" variant="ghost" className="h-8 gap-1 px-2" onClick={() => setViewing(x)}>
                  <Eye className="w-3.5 h-3.5" /><span className="hidden sm:inline">{a.details}</span>
                </Button>
                {/* Approving needs the received-payment screenshot, uploaded in the dialog. */}
                <Button size="sm" className="h-8 gap-1" disabled={busy || !x.proof_path} onClick={() => setViewing(x)}>
                  <Plus className="w-3.5 h-3.5" />{t.admin.payments.approve}
                </Button>
                <Button size="sm" variant="outline" className="h-8 gap-1" disabled={busy} onClick={() => openReject(x)}>
                  <Minus className="w-3.5 h-3.5" />{t.admin.payments.reject}
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Details + approve */}
      <Dialog open={!!view} onOpenChange={(o) => !o && closeView()}>
        <DialogContent size="lg">
          {view ? (
            <TopupReview
              key={view.id}
              txn={view}
              user={users[view.user_id]}
              name={nameOf(view)}
              isPhp={isPhp(view)}
              paidText={paidText}
              money={money}
              busy={deciding === view.id}
              onApprove={(receivedPath) => approve(view, receivedPath)}
              onReject={() => openReject(view)}
              onCopy={copy}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Reject with an optional reason */}
      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent size="sm">
          <DialogForm onSubmit={(e) => { e.preventDefault(); confirmReject(); }}>
            <DialogHeader>
              <DialogTitle>{a.rejectTitle}</DialogTitle>
              {rejecting ? (
                <DialogDescription>
                  {isPhp(rejecting) ? `${paidText(rejecting)} → ` : ""}{money(rejecting.amount)} · {nameOf(rejecting)}
                </DialogDescription>
              ) : null}
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="topup-reject-reason">{a.reason}</Label>
              <Input id="topup-reject-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={a.reasonHint} />
              <button type="button" onClick={() => setReason(a.rejectProofReason)} className="rounded-full border border-border px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-muted">
                {a.rejectProofReason}
              </button>
              <p className="text-xs text-muted-foreground">{a.reasonNote}</p>
            </div>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button type="submit" variant="destructive" disabled={!!deciding}>{t.admin.payments.reject}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>
    </div>
  );
}
