import React from "react";
import { Copy, Receipt } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useAdminUsersByIds, useAdminAuctionsByIds, useStaffCan } from "@/lib/queries/admin";
import { ProofImage, proofQuery } from "@/components/admin/AdminTopupApprovals";
import { useI18n } from "@/lib/i18n";
import { formatIn, formatRate } from "@/lib/topup";
import { formatMoney } from "@/lib/currency";
import ParticipantDetailDialog from "@/components/admin/ParticipantDetailDialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

/** Status chip shared by the ledger table and this dialog. */
export function TxStatus({ txn }) {
  const { t } = useI18n();
  const p = t.admin.payments;
  const s = txn?.status || "confirmed";
  const label =
    s === "confirmed" ? p.statusConfirmed
    : s === "pending" ? p.statusPending
    : s === "cancelled" ? p.statusCancelled
    : s === "failed" ? (txn.type === "topup" ? p.statusRejected : p.statusFailed)
    : s.replace(/^./, (c) => c.toUpperCase());
  const tone =
    s === "confirmed" ? "bg-success/10 text-success"
    : s === "pending" ? "bg-warning/15 text-warning"
    : "bg-destructive/10 text-destructive";
  return <span className={cn("inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", tone)}>{label}</span>;
}

const when = (v) => (v ? new Date(v).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : null);

/** Proof images of a top-up: only fetched when the dialog opens and the role may see them. */
function TopupImages({ txn }) {
  const { t } = useI18n();
  const a = t.admin.approvals;
  const can = useStaffCan();
  const allowed = can("payments.approve");
  const hasAny = !!(txn.proof_path || txn.received_proof_path);
  const proofs = useQuery({ ...proofQuery(txn.id), enabled: allowed && hasAny });
  const info = proofs.data || {};

  if (!hasAny) return null;
  if (!allowed) return <p className="text-xs text-muted-foreground">{t.admin.payments.tx.proofForbidden}</p>;

  const missing = info.purged ? a.purged : a.noProofLong;
  const failed = (path, url) => !!path && (proofs.isError || (proofs.isSuccess && !url));
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <ProofImage title={a.memberProof} url={info.proof_url} loading={!!txn.proof_path && proofs.isPending}
        failed={failed(txn.proof_path, info.proof_url)} missingText={missing} />
      <ProofImage title={a.receivedProof} url={info.received_url} loading={!!txn.received_proof_path && proofs.isPending}
        failed={failed(txn.received_proof_path, info.received_url)} missingText={missing} />
    </div>
  );
}


/** The clicked ledger row: amount, status, every stored field, notes and, for top-ups, both screenshots. */
function TransactionPanel({ txn, typeLabel }) {
  const { t } = useI18n();
  const x = t.admin.payments.tx;
  const users = useAdminUsersByIds(txn.received_proof_by ? [txn.received_proof_by] : [], "id, full_name, email");
  const auctions = useAdminAuctionsByIds(txn.auction_id ? [txn.auction_id] : []);

  const copy = async (value) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t.admin.approvals.copied);
    } catch {
      toast.error("Error");
    }
  };

  const checker = txn.received_proof_by ? users[txn.received_proof_by] : null;
  const foreign = !!txn.paid_currency && txn.paid_currency !== "USD";
  const amount = Number(txn.amount || 0);

  const fields = [
    { label: x.type, value: typeLabel(txn.type) },
    { label: x.status, value: <TxStatus txn={txn} /> },
    ...(foreign
      ? [
          { label: x.paid.replace("{currency}", txn.paid_currency), value: formatIn(txn.paid_amount, txn.paid_currency) },
          { label: x.fee, value: Number(txn.fee_amount) > 0 ? formatIn(txn.fee_amount, txn.paid_currency) : "—" },
          { label: x.rate, value: formatRate(txn.fx_rate, txn.paid_currency) },
        ]
      : []),
    { label: x.refCode, value: txn.reference_code, copy: true },
    { label: x.method, value: txn.type === "topup" ? txn.description || txn.provider : txn.provider },
    { label: x.reference, value: txn.reference, copy: true },
    { label: x.auction, value: txn.auction_id ? auctions[txn.auction_id]?.title || `…${txn.auction_id.slice(-6)}` : null },
    { label: x.created, value: when(txn.created_date) },
    { label: x.updated, value: txn.updated_date && txn.updated_date !== txn.created_date ? when(txn.updated_date) : null },
    ...(txn.received_proof_by
      ? [
          { label: x.receivedBy, value: checker?.full_name || checker?.email || `…${txn.received_proof_by.slice(-4)}` },
          { label: x.receivedAt, value: when(txn.received_proof_at) },
        ]
      : []),
  ].filter((f) => f.value || f.label === x.reference);

  const note = txn.type === "topup" ? txn.notes : txn.description || txn.notes;

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-3 rounded-xl bg-muted/50 px-4 py-3">
        <span className="text-sm text-muted-foreground">{x.amount}</span>
        <span className={cn("font-heading text-2xl font-extrabold", amount >= 0 ? "text-success" : "text-destructive")}>
          {amount >= 0 ? "+" : "−"}{formatMoney(Math.abs(amount))}
        </span>
      </div>

      {txn.status === "pending" && txn.type === "topup" ? (
        <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs font-medium text-warning">{x.pendingHint}</p>
      ) : null}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-border bg-muted/20 p-4 text-sm sm:grid-cols-3">
        {fields.map((d) => (
          <div key={d.label} className="min-w-0">
            <dt className="text-[11px] text-muted-foreground">{d.label}</dt>
            <dd className="flex items-center gap-1 min-w-0">
              <span className={cn("truncate font-medium", !d.value && "font-normal text-muted-foreground")} dir={d.copy ? "ltr" : undefined}>
                {d.value || "—"}
              </span>
              {d.copy && d.value ? (
                <button type="button" onClick={() => copy(d.value)} className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground" aria-label={`${t.admin.approvals.copy} ${d.label}`}>
                  <Copy className="w-3 h-3" />
                </button>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>

      {note ? (
        <div>
          <p className="text-[11px] text-muted-foreground">{x.notes}</p>
          <p className="whitespace-pre-line text-sm">{note}</p>
        </div>
      ) : null}

      {txn.type === "topup" ? <TopupImages txn={txn} /> : null}
    </div>
  );
}

/**
 * Admin → Payments → Transactions: clicking a member opens the same member file
 * as Participants (profile, money, activity, notes, auctions, bids, payments,
 * log), with the clicked transaction as the first, opening tab.
 */
export default function TransactionDetailsDialog({ txn, typeLabel, onOpenChange, onUpdate }) {
  const { t } = useI18n();
  const users = useAdminUsersByIds(txn ? [txn.user_id] : [], "*");
  const participant = txn ? { ...(users[txn.user_id] || {}), id: txn.user_id } : null;

  return (
    <ParticipantDetailDialog
      key={txn?.id || "none"}
      participant={participant}
      open={!!txn}
      onOpenChange={onOpenChange}
      onUpdate={onUpdate}
      leadTab={txn ? {
        value: "transaction",
        label: t.admin.payments.tx.tab,
        icon: Receipt,
        content: <TransactionPanel txn={txn} typeLabel={typeLabel} />,
      } : null}
    />
  );
}
