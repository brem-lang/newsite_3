import React, { useState } from "react";
import { Mail, CheckCircle2, Users, Bell, Phone, Copy, ChevronDown } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAdminBidsByAuctions, useAdminPage, useAdminUserMap, useAdminUsersByIds, useAdminWinnerPaymentsByAuctions, winnerPaymentFor, winnerPaymentsByAuctionsQuery, adminPageQuery, firstPage, warmAdmin, warmLabels, isLabelLoading, isLookupLoading } from "@/lib/queries/admin";
import LabelPlaceholder from "@/components/admin/LabelPlaceholder";
import { useQueryClient } from "@tanstack/react-query";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import TestBadge from "@/components/admin/TestBadge";
import PaymentReminderButton from "@/components/admin/PaymentReminderButton";
import AdminPagination from "@/components/admin/AdminPagination";
import { adminKeys } from "@/lib/queries/keys";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { noWinnerReason } from "@/lib/auction";
import { sendEmail, sendInApp } from "@/lib/messaging";
import AuctionBidsLog from "@/components/admin/AuctionBidsLog";

import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogDescription
} from "@/components/ui/dialog";

import { formatMoney } from "@/lib/currency";
const RESULTS = { where: { status: ["ended", "archived"] }, sort: "-created_date" };
const PAGE_SIZE = 10;

/** Route loader: the first page of results (paged in Postgres), its winners and payment records. */
export const prefetch = async (qc) => {
  const params = firstPage(RESULTS, PAGE_SIZE);
  const [first] = await warmAdmin(qc, adminPageQuery("Auction", adminKeys.resultsPage(params), params));
  const ended = first?.rows || [];
  await warmLabels(qc, ended, {
    users: ["winner_id"],
    userFields: "*",
    extra: [winnerPaymentsByAuctionsQuery(ended.filter((a) => a.winner_id).map((a) => a.id))],
  });
};

export default function AdminResults() {
  const { t } = useI18n();
  const table = useAdminPage("Auction", adminKeys.resultsPage, RESULTS, { initialPageSize: PAGE_SIZE });
  const { rows: ended, isPending: loading } = table;
  const total = table.total;
  const load = () => table.refresh();
  // Full winner profiles (email, phone) for just this page.
  const users = useAdminUsersByIds(ended.map((a) => a.winner_id), "*");
  const bidders = useAdminUserMap(); // shared name lookup for the bid logs
  // Payment records decide "paid" (same as Winner payments and Fulfilment).
  const payments = useAdminWinnerPaymentsByAuctions(ended.filter((a) => a.winner_id).map((a) => a.id));
  // No-winner rows: their bids say WHY (no numbers at all vs every number cancelled).
  const { bids: noWinnerBids, loading: reasonsLoading } = useAdminBidsByAuctions(ended.filter((a) => !a.winner_id).map((a) => a.id));

  const reasonText = (a) => t.results.noWinnerReason[noWinnerReason(a, noWinnerBids)] || t.admin.results.noWinner;
  const qc = useQueryClient();
  const askConfirm = useConfirm();
  const [contact, setContact] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState({ subject: "", body: "" });
  // Accordion: which rows show their details (contact, reason, bid log).
  const [openIds, setOpenIds] = useState(() => new Set());
  const toggle = (id) => setOpenIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });


  // Same server action as Winner payments: updates the payment record and
  // the auction, releases the winner's hold and tells them.
  const markPaid = async (a, payment) => {
    if (!payment) return;
    const ok = await askConfirm({
      title: t.admin.results.markPaid,
      description: `${a.title} · ${formatMoney(Number(payment.amount || 0))}`,
      confirmLabel: t.admin.results.markPaid,
    });
    if (!ok) return;
    try {
      const res = await base44.functions.invoke("markWinnerPaid", { payment_id: payment.id });
      if (res.data?.error) { toast.error(res.data.error); return; }
      toast.success(t.admin.results.markPaidDone);
      qc.invalidateQueries({ queryKey: adminKeys.winnerPaymentsAll() });
      load();
    } catch (e) { toast.error(e.message || "Error"); }
  };

  const send = async (channel) => {
    if (!contact?.winner) return toast.error(t.admin.results.noWinner);
    setBusy(true);
    try {
      const subject = msg.subject || t.admin.results.title;
      if (channel === "inapp") {
        if (!msg.body.trim()) { toast.error(t.admin.results.message); return; }
        // Opens the auction when tapped in the winner's bell.
        await sendInApp(contact.winner, subject, msg.body.trim(), "info", { auction_id: contact.auction.id });
      } else {
        await sendEmail(contact.winner, subject, msg.body);
      }
      await base44.entities.Auction.update(contact.auction.id, { winner_notified: true });
      toast.success(channel === "inapp" ? t.admin.results.sentInApp : t.admin.results.sent);
      setContact(null);
      setMsg({ subject: "", body: "" });
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return null;

  return (
    // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
    <div className="space-y-4 admin-fill">
      <div className={cn("admin-table-card rounded-2xl border border-border bg-card overflow-hidden", table.isPlaceholderData && "opacity-60")}>
        <div className="admin-table-scroll">
          <table className="w-full text-sm">
            <thead className="bg-secondary/50 text-muted-foreground">
              <tr>
                <th className="w-10 px-2 py-3" aria-hidden="true" />
                <th className="text-start font-medium px-4 py-3">{t.admin.fulfilment?.colAuction || "Auction"}</th>
                <th className="text-start font-medium px-4 py-3">{t.admin.results.winner}</th>
                <th className="text-start font-medium px-4 py-3">{t.admin.results.winningBid}</th>
                <th className="text-start font-medium px-4 py-3 hidden md:table-cell">{t.admin.results.participants}</th>
                <th className="text-start font-medium px-4 py-3">{t.admin.fields?.status || "Status"}</th>
                <th className="text-end font-medium px-4 py-3">{t.admin.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {total === 0 ? (
                <tr><td colSpan={7} className="p-12 text-center text-muted-foreground">{t.admin.results.empty}</td></tr>
              ) : ended.map((a) => {
                const u = users[a.winner_id];
                const filled = a.subscriber_ids?.length || 0;
                const payment = a.winner_id ? winnerPaymentFor(payments, a.id, a.winner_id) : null;
                // Paid on the payment record, or (older wins) on the auction.
                const paid = payment ? payment.status === "paid" : !!a.paid;
                // Until this page's payment records arrive, don't guess paid/unpaid.
                const payLoading = !!a.winner_id && isLookupLoading(payments);
                const winnerLoading = isLabelLoading(users, a.winner_id);
                const open = openIds.has(a.id);
                const canCollect = a.winner_id && !payLoading && !paid && payment?.status === "pending";
                const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
                return (
                  <React.Fragment key={a.id}>
                    <tr
                      onClick={() => toggle(a.id)}
                      aria-expanded={open}
                      className={cn("cursor-pointer transition-colors", open ? "bg-secondary/40" : "hover:bg-secondary/30")}
                    >
                      <td className="px-2 py-3 text-center">
                        <ChevronDown className={cn("w-4 h-4 mx-auto text-muted-foreground transition-transform", open && "rotate-180")} />
                      </td>
                      <td className="px-4 py-3 max-w-[260px]">
                        <p className="font-medium truncate">{a.title} <TestBadge show={a.is_test} /></p>
                        <p className="text-xs text-muted-foreground">{t.admin.results.endedAt}: {a.end_time ? new Date(a.end_time).toLocaleDateString("en-GB") : "—"}</p>
                      </td>
                      <td className="px-4 py-3 max-w-[200px]">
                        {a.winner_id ? (
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate">{u ? (u.full_name || u.email) : winnerLoading ? <LabelPlaceholder /> : "—"}</span>
                            {a.winner_notified && <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-success" aria-label={t.admin.results.notified} />}
                          </span>
                        ) : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-4 py-3 tabular-nums font-semibold">{a.winner_id ? formatMoney(a.current_price || 0) : "—"}</td>
                      <td className="px-4 py-3 tabular-nums hidden md:table-cell">{filled}</td>
                      <td className="px-4 py-3">
                        {payLoading ? (
                          <LabelPlaceholder className="w-16 h-6" />
                        ) : a.winner_id ? (
                          <span className={cn("text-xs font-semibold px-2.5 py-1 rounded-full whitespace-nowrap", paid ? "bg-success/15 text-success" : "bg-warning/15 text-warning")}>
                            {paid ? t.admin.results.paid : t.admin.results.unpaid}
                          </span>
                        ) : (
                          // No winner, so there is nothing to pay.
                          <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-muted text-muted-foreground whitespace-nowrap">
                            {t.results.noWinner}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                          {a.winner_id && (
                            <Button size="icon" variant="ghost" className="h-8 w-8" title={t.admin.results.contactWinner} aria-label={t.admin.results.contactWinner}
                              onClick={stop(() => { setContact({ auction: a, winner: u }); setMsg({ subject: `${t.admin.results.title}: ${a.title}`, body: "" }); })}>
                              <Mail className="w-4 h-4" />
                            </Button>
                          )}
                          {canCollect && (
                            <>
                              <PaymentReminderButton payment={payment} auction={a} className="h-8 text-xs" />
                              <Button size="sm" className="h-8 gap-1.5 text-xs" onClick={stop(() => markPaid(a, payment))}><CheckCircle2 className="w-3.5 h-3.5" />{t.admin.results.markPaid}</Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>

                    {open && (
                      <tr className="bg-secondary/20">
                        <td colSpan={7} className="p-0">
                          <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
                            <div className="space-y-3">
                              {a.winner_id ? (
                                u ? <WinnerContact user={u} t={t} /> : <LabelPlaceholder className="w-48" />
                              ) : (
                                <p className="rounded-xl border border-border bg-card p-3 text-sm font-medium text-muted-foreground">
                                  {reasonsLoading ? <LabelPlaceholder className="w-64" /> : reasonText(a)}
                                </p>
                              )}
                              <div className="grid grid-cols-3 gap-3 rounded-xl border border-border bg-card p-3">
                                <Field label={t.admin.results.participants} value={filled} />
                                <Field label={t.admin.results.winningBid} value={a.winner_id ? formatMoney(a.current_price || 0) : "—"} />
                                <Field label={t.admin.results.endedAt} value={a.end_time ? new Date(a.end_time).toLocaleString("en-GB") : "—"} />
                              </div>
                              {a.winner_notified && (
                                <span className="inline-flex items-center gap-1 text-xs text-success"><CheckCircle2 className="w-3.5 h-3.5" />{t.admin.results.notified}</span>
                              )}
                            </div>
                            <div className="rounded-xl border border-border bg-card overflow-hidden [&>div]:border-t-0">
                              <AuctionBidsLog auction={a} users={bidders} defaultOpen />
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        <AdminPagination {...table.pagination} />
      </div>

      <Dialog open={!!contact} onOpenChange={(o) => !o && setContact(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Mail className="w-4 h-4" />{t.admin.results.contactTitle}</DialogTitle>
            {contact?.winner && (
              <DialogDescription>{contact.winner.full_name || contact.winner.email}{contact.winner.phone ? ` · ${contact.winner.phone}` : ""}</DialogDescription>
            )}
          </DialogHeader>
          <div className="grid gap-4">
            <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">{t.admin.results.contactHint}</p>
            <div>
              <Label>{t.admin.results.subject}</Label>
              <Input value={msg.subject} onChange={(e) => setMsg({ ...msg, subject: e.target.value })} className="mt-1" />
            </div>
            <div>
              <Label>{t.admin.results.message}</Label>
              <Textarea value={msg.body} onChange={(e) => setMsg({ ...msg, body: e.target.value })} rows={5} className="mt-1" />
            </div>
          </div>
          <DialogFooter className="flex gap-2">
            <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
            <Button variant="outline" className="gap-2" onClick={() => send("email")} disabled={busy}><Mail className="w-4 h-4" />{t.admin.results.send}</Button>
            <Button className="gap-2" onClick={() => send("inapp")} disabled={busy}><Bell className="w-4 h-4" />{busy ? t.admin.results.sending : t.admin.results.sendInApp}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function WinnerContact({ user, t }) {
  const r = t.admin.results;
  const copy = async (value) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(r.copied);
    } catch {
      toast.error("Error");
    }
  };
  const rows = [
    // Plain text (no tap-to-call); copy it with the button.
    { key: "phone", icon: Phone, label: r.phone, value: user.phone, href: null },
    { key: "email", icon: Mail, label: r.email, value: user.email, href: user.email ? `mailto:${user.email}` : null },
  ];
  return (
    <div className="grid gap-2 rounded-xl border border-border bg-secondary/30 p-3 sm:grid-cols-2">
      {rows.map(({ key, icon: Icon, label, value, href }) => (
        <div key={key} className="flex min-w-0 items-center gap-2">
          <Icon className="w-4 h-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-[11px] text-muted-foreground">{label}</p>
            {value && href ? (
              <a href={href} dir="ltr" className="block truncate text-sm font-semibold text-foreground hover:text-primary hover:underline">
                {value}
              </a>
            ) : value ? (
              <p dir="ltr" className="truncate text-sm font-semibold text-foreground select-all">{value}</p>
            ) : (
              <p className="text-sm text-muted-foreground">{r.notProvided}</p>
            )}
          </div>
          {value ? (
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => copy(value)} aria-label={`${r.copy} ${label}`}>
              <Copy className="w-3.5 h-3.5" />
            </Button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function Field({ label, value }) {
  return (
    <div className="space-y-0.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm font-semibold truncate">{value}</p>
    </div>
  );
}