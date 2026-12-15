import React, { useEffect, useState } from "react";
import { Copy, CheckCircle2, XCircle, Clock, RefreshCw, Search } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAdminUsersByIds, useAdminAuctionsByIds, adminSection, adminRpc, warmAdmin, warmLabels, isLabelLoading } from "@/lib/queries/admin";
import LabelPlaceholder from "@/components/admin/LabelPlaceholder";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import AdminPagination from "@/components/admin/AdminPagination";
import TestBadge from "@/components/admin/TestBadge";
import PaymentReminderButton from "@/components/admin/PaymentReminderButton";
import { adminKeys } from "@/lib/queries/keys";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogForm
} from "@/components/ui/dialog";

import { formatMoney } from "@/lib/currency";
const STATUSES = ["pending", "paid", "void"];

/**
 * Manual winner payments: every win is recorded unpaid with a payment link.
 * Admins send the link, confirm the payment by hand, or void the win so the
 * runner-up is promoted.
 */
const NONE = [];

/** One server page of wins (listWinnerPayments): status, search and paging run on the server. */
const pageQuery = (params) =>
  adminSection(adminKeys.winnerPaymentsPage(params), async () => {
    const res = await base44.functions.invoke("listWinnerPayments", params);
    if (res.data?.error) throw new Error(res.data.error);
    return { payments: [], total: 0, pageCount: 1, ...res.data };
  }, { placeholderData: keepPreviousData });

/** Stat cards over every win (admin_winner_payment_totals). */
const totalsQuery = () =>
  adminSection(adminKeys.winnerPaymentsTotals(), async () => ({ pending: 0, paid: 0, count: 0, ...((await adminRpc("admin_winner_payment_totals")) || {}) }));

const FIRST = { status: "pending", search: "", page: 1, pageSize: 25 };

/** Route loader: the totals, the first page and its names. */
export const prefetch = async (qc) => {
  const [, first] = await warmAdmin(qc, totalsQuery(), pageQuery(FIRST));
  await warmLabels(qc, first?.payments, { users: ["user_id"], auctions: ["auction_id"] });
};

export default function AdminWinnerPayments() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [status, setStatus] = useState(FIRST.status);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(FIRST.pageSize);
  const search = useDebouncedValue(q.trim());
  useEffect(() => { setPage(1); }, [status, search, pageSize]);
  const { data, isPending: loading, error: loadError } = useQuery(pageQuery({ status, search, page, pageSize }));
  const rows = data?.payments ?? NONE;
  const { data: totals = { pending: 0, paid: 0, count: 0 } } = useQuery(totalsQuery());
  const load = () => qc.invalidateQueries({ queryKey: adminKeys.winnerPaymentsAll() });
  useEffect(() => { if (loadError) toast.error(loadError.message || "Error"); }, [loadError]);
  // Labels for just this page.
  const auctions = useAdminAuctionsByIds(rows.map((r) => r.auction_id));
  const users = useAdminUsersByIds(rows.map((r) => r.user_id));
  const [busy, setBusy] = useState(false);
  const [payDialog, setPayDialog] = useState(null);
  const [form, setForm] = useState({ reference: "", note: "" });


  const filtered = rows;
  const total = data?.total ?? 0;
  const pagination = { page: Math.min(page, data?.pageCount || 1), pageSize, total, onPage: setPage, onPageSize: setPageSize };

  const linkFor = (r) => `${window.location.origin}/pay/${r.token}`;

  const copyLink = async (r) => {
    try {
      await navigator.clipboard.writeText(linkFor(r));
      toast.success(t.admin.winnerPayments?.linkCopied || "Payment link copied");
    } catch {
      toast.error(linkFor(r));
    }
  };

  const confirmPaid = async () => {
    if (!payDialog) return;
    setBusy(true);
    try {
      const res = await base44.functions.invoke("markWinnerPaid", {
        payment_id: payDialog.id,
        reference: form.reference,
        note: form.note,
      });
      if (res.data?.error) { toast.error(res.data.error); return; }
      toast.success(t.admin.winnerPayments?.markedPaid || "Marked as paid");
      setPayDialog(null);
      setForm({ reference: "", note: "" });
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  const voidWin = async (r) => {
    setBusy(true);
    try {
      const res = await base44.functions.invoke("voidWin", { payment_id: r.id });
      if (res.data?.error) { toast.error(res.data.error); return; }
      toast.success(
        res.data?.promoted
          ? (t.admin.winnerPayments?.promoted || "Runner-up promoted")
          : (t.admin.winnerPayments?.noRunnerUp || "No runner-up left"),
      );
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  return (
    // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
    <div className="space-y-3 admin-fill">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label={t.admin.winnerPayments?.awaiting || "Awaiting payment"} value={formatMoney(Number(totals.pending))} tone="amber" />
        <Stat label={t.admin.winnerPayments?.collected || "Collected"} value={formatMoney(Number(totals.paid))} tone="emerald" />
        <Stat label={t.admin.winnerPayments?.wins || "Total wins"} value={totals.count} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.admin.search || "Search"} className="h-9 rounded-lg ps-9" />
        </div>
        {["all", ...STATUSES].map((s) => (
          <Button key={s} size="sm" variant={status === s ? "default" : "outline"} className="px-4 text-xs capitalize" onClick={() => setStatus(s)}>
            {s === "all" ? (t.admin.all || "All") : s}
          </Button>
        ))}
        <div className="ms-auto flex items-center gap-2">
          <Button variant="outline" size="sm" className="gap-1.5 px-4 text-xs" onClick={load} disabled={loading}>
            <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
            {t.admin.refresh || "Refresh"}
          </Button>
        </div>
      </div>

      <div className="admin-table-card rounded-2xl border border-border bg-card overflow-hidden">
        <div className="admin-table-scroll">
          <table className="w-full text-sm">
            <thead className="bg-secondary/50 text-muted-foreground">
              <tr>
                <th className="text-start font-medium px-4 py-3">{t.admin.fulfilment?.colAuction || "Auction"}</th>
                <th className="text-start font-medium px-4 py-3">{t.admin.fulfilment?.colWinner || "Winner"}</th>
                <th className="text-end font-medium px-4 py-3">{t.admin.winnerPayments?.amount || "Amount"}</th>
                <th className="text-start font-medium px-4 py-3">{t.admin.fields?.status || "Status"}</th>
                <th className="text-start font-medium px-4 py-3 hidden lg:table-cell">{t.admin.winnerPayments?.paidCol || "Paid on / reference"}</th>
                <th className="text-end font-medium px-4 py-3">{t.admin.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading ? (
                <tr><td colSpan={6} className="p-10 text-center text-muted-foreground">Loading…</td></tr>
              ) : total === 0 ? (
                <tr><td colSpan={6} className="p-10 text-center text-muted-foreground">{t.admin.winnerPayments?.empty || "No winner payments yet."}</td></tr>
              ) : filtered.map((r) => {
                const u = users[r.user_id];
                const a = auctions[r.auction_id];
                return (
                  <tr key={r.id} className="hover:bg-secondary/30">
                    <td className="px-4 py-3 max-w-[260px]">
                      <p className="font-medium truncate">
                        {a?.title || (isLabelLoading(auctions, r.auction_id) ? <LabelPlaceholder className="w-40" /> : r.auction_id)} <TestBadge show={a?.is_test} />
                      </p>
                      <p className="text-xs text-muted-foreground">{t.admin.winnerPayments?.round || "Round"} {r.round}</p>
                    </td>
                    <td className="px-4 py-3 max-w-[200px] truncate">
                      {u?.full_name || u?.email || (isLabelLoading(users, r.user_id) ? <LabelPlaceholder /> : r.user_id)}
                    </td>
                    <td className="px-4 py-3 text-end font-semibold tabular-nums whitespace-nowrap">{formatMoney(Number(r.amount || 0))}</td>
                    <td className="px-4 py-3"><StatusBadge status={r.status} t={t} /></td>
                    <td className="px-4 py-3 text-xs text-muted-foreground hidden lg:table-cell">
                      {r.status === "paid" && (r.paid_at || r.paid_reference) ? (
                        <>
                          {r.paid_at && <span className="block whitespace-nowrap">{new Date(r.paid_at).toLocaleString("en-GB")}</span>}
                          {r.paid_reference && <span className="block font-mono">{r.paid_reference}</span>}
                        </>
                      ) : "—"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button size="iconSm" variant="ghost" title={t.admin.winnerPayments?.copyLink || "Copy payment link"} aria-label={t.admin.winnerPayments?.copyLink || "Copy payment link"}
                          onClick={() => copyLink(r)}>
                          <Copy className="w-4 h-4" />
                        </Button>
                        {r.status === "pending" && (
                          <>
                            <PaymentReminderButton payment={r} auction={a} className="text-xs" />
                            <Button size="sm" className="gap-1.5 text-xs" disabled={busy} onClick={() => { setPayDialog(r); setForm({ reference: "", note: "" }); }}>
                              <CheckCircle2 className="w-3.5 h-3.5" />{t.admin.winnerPayments?.markPaid || "Mark as paid"}
                            </Button>
                            <Button size="iconSm" variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => voidWin(r)}
                              title={t.admin.winnerPayments?.voidWin || "Void & promote runner-up"} aria-label={t.admin.winnerPayments?.voidWin || "Void & promote runner-up"}>
                              <XCircle className="w-4 h-4" />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <AdminPagination {...pagination} />
      </div>

      <Dialog open={!!payDialog} onOpenChange={(o) => !o && setPayDialog(null)}>
        <DialogContent>
          <DialogForm onSubmit={(e) => { e.preventDefault(); confirmPaid(); }}>
            <DialogHeader>
              <DialogTitle>{t.admin.winnerPayments?.markPaid || "Mark as paid"}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-4">
              <div>
                <Label htmlFor="winner-pay-f1">{t.admin.winnerPayments?.reference || "Reference"}</Label>
                <Input id="winner-pay-f1" value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} className="mt-1" />
              </div>
              <div>
                <Label htmlFor="winner-pay-f2">{t.admin.winnerPayments?.note || "Note"}</Label>
                <Input id="winner-pay-f2" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} className="mt-1" />
              </div>
            </div>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button type="submit" disabled={busy}>{t.admin.save || "Save"}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value, tone }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn(
        "font-heading text-xl font-bold mt-1",
        tone === "amber" && "text-warning",
        tone === "emerald" && "text-success",
      )}>{value}</p>
    </div>
  );
}

function StatusBadge({ status, t }) {
  const map = {
    pending: { cls: "bg-warning/15 text-warning", icon: Clock, label: t.admin.winnerPayments?.pending || "Awaiting payment" },
    paid: { cls: "bg-success/15 text-success", icon: CheckCircle2, label: t.admin.winnerPayments?.paid || "Paid" },
    void: { cls: "bg-muted text-muted-foreground", icon: XCircle, label: t.admin.winnerPayments?.voided || "Voided" },
  };
  const s = map[status] || map.pending;
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-full whitespace-nowrap", s.cls)}>
      <Icon className="w-3 h-3" />{s.label}
    </span>
  );
}
