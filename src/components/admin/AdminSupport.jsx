import React, { useMemo, useState } from "react";
import { LifeBuoy, RotateCcw, Search, Send } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { base44 } from "@/api/base44Client";
import {
  adminPageQuery, adminSection, firstPage, isLabelLoading, useAdminAuctionsByIds, useAdminMe, useAdminPage, warmAdmin,
} from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { useInvalidateOn } from "@/lib/queries/live";
import { useUpdateTicket } from "@/lib/queries/support";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import AdminPagination from "@/components/admin/AdminPagination";
import { useDiscardGuard } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import SelectField from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";

const STATUSES = ["open", "pending", "resolved", "closed"];
const CATEGORIES = ["general", "dispute", "payment", "technical", "other"];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** label(s, "status", "open") -> s.statusOpen, or the raw value when it is unknown. */
const label = (s, kind, value) => (value ? s[kind + cap(value)] || value : "—");

const STATUS_CLS = {
  open: "bg-success/15 text-success", pending: "bg-warning/15 text-warning",
  resolved: "bg-info/15 text-info", closed: "bg-secondary text-muted-foreground",
};
const PRIORITY_CLS = { high: "text-destructive", normal: "text-foreground", low: "text-muted-foreground" };

const SEARCH_COLUMNS = ["subject", "body", "user_name", "user_email"];
const filtersFor = ({ status = "all", category = "all", term = "" } = {}) => ({
  sort: "-created_date",
  where: { ...(status !== "all" && { status }), ...(category !== "all" && { category }) },
  ...(term && { search: { columns: SEARCH_COLUMNS, term } }),
});

/** Status tab counts, one exact count each. */
const countsQuery = () =>
  adminSection(adminKeys.supportCounts(), async () => {
    const T = base44.entities.SupportTicket;
    const [all, ...each] = await Promise.all([T.count(), ...STATUSES.map((status) => T.count({ where: { status } }))]);
    return { all, ...Object.fromEntries(STATUSES.map((status, i) => [status, each[i]])) };
  });

/** Route loader: the tab counts and the first page of tickets. */
export const prefetch = (qc) => {
  const params = firstPage(filtersFor());
  return warmAdmin(qc, countsQuery(), adminPageQuery("SupportTicket", adminKeys.supportPage(params), params));
};

/** Admin → Support: member tickets; opening one shows the message and the reply box. */
export default function AdminSupport() {
  const { t } = useI18n();
  const s = t.admin.support;
  const [status, setStatus] = useState("all");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(null);
  const term = useDebouncedValue(query.trim());

  const table = useAdminPage("SupportTicket", adminKeys.supportPage, filtersFor({ status, category, term }));
  const { data: counts } = useQuery(countsQuery());
  // New tickets (and other staff's changes) refresh the list and the counts.
  useInvalidateOn(base44.entities.SupportTicket, adminKeys.supportAll(), { throttleMs: 2000 });

  const filtered = !!term || category !== "all" || status !== "all";

  return (
    // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
    <div className="space-y-3 admin-fill">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={s.search} aria-label={s.search} className="h-9 rounded-lg ps-9" />
        </div>
        <SelectField value={category} onChange={(e) => setCategory(e.target.value)} aria-label={s.category} className="h-9 w-36">
          <option value="all">{s.allTypes}</option>
          {CATEGORIES.map((c) => <option key={c} value={c}>{label(s, "cat", c)}</option>)}
        </SelectField>
        <div role="group" aria-label={s.status} className="flex flex-wrap gap-2">
          {["all", ...STATUSES].map((id) => (
            <Button key={id} size="sm" variant={status === id ? "default" : "outline"} aria-pressed={status === id} onClick={() => setStatus(id)}>
              {label(s, "filter", id)} <span className="tabular-nums opacity-70">{counts?.[id] ?? "—"}</span>
            </Button>
          ))}
        </div>
      </div>

      <div className={cn("admin-table-card overflow-hidden rounded-2xl border border-border bg-card", table.isPlaceholderData && "opacity-60")}>
        <div className="admin-table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="text-start">{s.colTicket}</th>
                <th className="hidden text-start sm:table-cell">{s.colMember}</th>
                <th className="hidden text-start xl:table-cell">{s.category}</th>
                <th className="hidden text-start xl:table-cell">{s.priority}</th>
                <th className="text-start">{s.status}</th>
                <th className="hidden text-start 2xl:table-cell">{s.colReplied}</th>
                <th className="hidden text-start md:table-cell">{s.colReceived}</th>
                <th className="hidden text-end xl:table-cell">{t.admin.actions}</th>
              </tr>
            </thead>
            <tbody>
              {table.isPending ? null : table.error ? (
                <tr>
                  <td colSpan={8} className="p-10 text-center text-muted-foreground">
                    <p className="mb-3">{s.loadError}</p>
                    <Button variant="outline" size="sm" onClick={() => table.refetch()}>{s.retry}</Button>
                  </td>
                </tr>
              ) : !table.rows.length ? (
                <tr>
                  <td colSpan={8} className="p-10 text-center text-muted-foreground">
                    <LifeBuoy className="mx-auto mb-3 h-8 w-8 opacity-30" aria-hidden="true" />
                    {filtered ? s.noMatch : s.noTickets}
                  </td>
                </tr>
              ) : table.rows.map((it) => (
                <tr key={it.id} onClick={() => setActive(it)} className="cursor-pointer hover:bg-secondary/30">
                  <td className="w-full max-w-0">
                    <button type="button" onClick={(e) => { e.stopPropagation(); setActive(it); }} className="block max-w-full truncate text-start font-medium hover:text-accent hover:underline">
                      {it.subject}
                    </button>
                    <p className="truncate text-xs text-muted-foreground">
                      <span className="sm:hidden">{it.user_name || it.user_email || "—"} · </span>{it.body}
                    </p>
                  </td>
                  <td className="hidden sm:table-cell">
                    <p className="max-w-[200px] truncate">{it.user_name || it.user_email || "—"}</p>
                    {it.user_name && it.user_email && <p className="max-w-[200px] truncate text-xs text-muted-foreground">{it.user_email}</p>}
                  </td>
                  <td className="hidden whitespace-nowrap xl:table-cell">{label(s, "cat", it.category)}</td>
                  <td className={cn("hidden whitespace-nowrap font-medium xl:table-cell", PRIORITY_CLS[it.priority])}>{label(s, "priority", it.priority)}</td>
                  <td><StatusBadge status={it.status} s={s} /></td>
                  <td className="hidden whitespace-nowrap text-muted-foreground 2xl:table-cell">{it.replied_at ? shortDate(it.replied_at) : s.notReplied}</td>
                  <td className="hidden whitespace-nowrap text-muted-foreground md:table-cell">{shortDate(it.created_date)}</td>
                  <td className="hidden text-end xl:table-cell">
                    <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setActive(it); }} aria-label={`${s.openTicket}: ${it.subject}`}>{s.openTicket}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <AdminPagination {...table.pagination} />
      </div>

      <TicketDialog ticket={active} onClose={() => setActive(null)} />
    </div>
  );
}

const DATE = { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" };
const shortDate = (v) => new Date(v).toLocaleString("en-GB", DATE);

function StatusBadge({ status, s }) {
  return (
    <span className={cn("inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold", STATUS_CLS[status] || "bg-secondary")}>
      {label(s, "status", status)}
    </span>
  );
}

function TicketDialog({ ticket, onClose }) {
  const { markDirty, guard } = useDiscardGuard(!!ticket);
  return (
    <Dialog open={!!ticket} onOpenChange={guard((open) => !open && onClose())}>
      {ticket && <Ticket key={ticket.id} ticket={ticket} onClose={onClose} onChange={markDirty} />}
    </Dialog>
  );
}

function Ticket({ ticket, onClose, onChange }) {
  const { t } = useI18n();
  const s = t.admin.support;
  const me = useAdminMe();
  const update = useUpdateTicket();
  const [reply, setReply] = useState(ticket.staff_reply || "");
  const auctionIds = useMemo(() => (ticket.auction_id ? [ticket.auction_id] : []), [ticket.auction_id]);
  const auctions = useAdminAuctionsByIds(auctionIds);
  const auction = ticket.auction_title || auctions[ticket.auction_id]?.title
    || (ticket.auction_id && !isLabelLoading(auctions, ticket.auction_id) ? ticket.auction_id : "");
  const text = reply.trim();

  const save = async (status, withReply) => {
    // The member can only read a reply (they can't answer in the ticket), so
    // "Awaiting user" and "Send & resolve" both need one.
    if (withReply && !text) return toast.error(s.replyRequired);
    try {
      const { announced, notifyFailed } = await update.mutateAsync({
        ticket, status, reply: withReply ? text : "", staffId: me?.id,
        notice: {
          title: t.supportCenter.replyNoticeTitle.replace("{subject}", ticket.subject || ""),
          body: t.supportCenter.replyNoticeBody,
        },
      });
      if (notifyFailed) toast.error(s.notifyFailed);
      else toast.success(announced ? s.replyNotified : status === "resolved" ? s.resolved : status === "closed" ? s.closed : t.admin.saved);
      onClose();
    } catch (e) {
      toast.error(e.message || "Error");
    }
  };

  return (
    <DialogContent size="lg" onChange={onChange}>
      <DialogHeader>
        <DialogTitle className="break-words">{ticket.subject}</DialogTitle>
      </DialogHeader>
      <div className="grid gap-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
          <Detail name={s.status}><StatusBadge status={ticket.status} s={s} /></Detail>
          <Detail name={s.priority}><span className={cn("font-medium", PRIORITY_CLS[ticket.priority])}>{label(s, "priority", ticket.priority)}</span></Detail>
          <Detail name={s.category}>{label(s, "cat", ticket.category)}</Detail>
          <Detail name={s.colReceived}>{shortDate(ticket.created_date)}</Detail>
          {auction && <Detail name={s.auction} className="col-span-2 sm:col-span-4">{auction}</Detail>}
        </dl>
        <section className="rounded-xl border border-border bg-secondary/30 p-4">
          <p className="text-sm font-medium">{ticket.user_name || ticket.user_email || "—"}</p>
          {ticket.user_name && ticket.user_email && <p className="break-all text-xs text-muted-foreground">{ticket.user_email}</p>}
          <p className="mt-3 max-h-64 overflow-y-auto whitespace-pre-line break-words text-sm">{ticket.body}</p>
        </section>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <Label htmlFor="ticket-reply">{s.reply}</Label>
            {ticket.replied_at && <span className="text-xs text-muted-foreground">{s.previousReply}: {shortDate(ticket.replied_at)}</span>}
          </div>
          <Textarea id="ticket-reply" rows={5} value={reply} onChange={(e) => setReply(e.target.value)} placeholder={s.replyPlaceholder} aria-describedby="ticket-reply-hint" />
          <p id="ticket-reply-hint" className="text-xs text-muted-foreground">{s.replyHint}</p>
        </div>
      </div>
      <DialogFooter className="flex-wrap gap-2 sm:gap-2">
        <Button size="sm" variant="ghost" onClick={() => save("closed", false)} disabled={update.isPending || ticket.status === "closed"} className="sm:me-auto">{s.close}</Button>
        <Button size="sm" variant="outline" onClick={() => save("pending", true)} disabled={update.isPending || !text}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> {s.setPending}
        </Button>
        <Button size="sm" onClick={() => save("resolved", true)} disabled={update.isPending || !text}>
          <Send className="h-3.5 w-3.5" aria-hidden="true" /> {update.isPending ? t.admin.saving : s.sendReply}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function Detail({ name, className, children }) {
  return (
    <div className={className}>
      <dt className="mb-1 text-xs text-muted-foreground">{name}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}
