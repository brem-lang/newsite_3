import React, { useState } from "react";
import { Info, Search, ShieldCheck, UserCheck, X } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAdminUserPage, adminUserListQuery, adminUserStatusCountsQuery, ADMIN_USER_LIST_KEY, warmAdmin } from "@/lib/queries/admin";
import AdminPagination from "@/components/admin/AdminPagination";
import { logAdminAction } from "@/lib/adminAudit";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter, DialogClose, DialogForm } from "@/components/ui/dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const STATUS_CLS = {
  pending: "bg-warning/15 text-warning",
  verified: "bg-success/15 text-success",
  rejected: "bg-destructive/15 text-destructive"
};

// Confirming their email verifies a member by itself (verify_on_email_confirm in
// the database). This page is for the exceptions: one table, filtered by status.
// Members only (staff accounts are never verified); paged and counted on the server.
const STATUSES = ["pending", "verified", "rejected"];
const TABS = [...STATUSES, "all"];
const filtersFor = (tab = "pending", search = "") => ({
  status: tab === "all" ? STATUSES : [tab],
  ...(search && { search }),
});
const COUNTS = {};

/** Route loader: the tab counts and the first page of the default (Pending) tab. */
export const prefetch = (qc) =>
  warmAdmin(
    qc,
    adminUserStatusCountsQuery(COUNTS),
    adminUserListQuery({ ...filtersFor(), page: 1, pageSize: 25 }),
  );

export default function AdminVerification() {
  const { t, format } = useI18n();
  const v = t.admin.verification;
  const qc = useQueryClient();
  const [tab, setTab] = useState("pending");
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query.trim());
  const table = useAdminUserPage(filtersFor(tab, search));
  const { data: stats } = useQuery(adminUserStatusCountsQuery(COUNTS));
  const counts = stats && { ...stats, all: STATUSES.reduce((n, k) => n + Number(stats[k] || 0), 0) };
  // Refreshes the list, the counts, and the Participants table.
  const load = () => qc.invalidateQueries({ queryKey: ADMIN_USER_LIST_KEY });
  const [busy, setBusy] = useState("");
  const [rejecting, setRejecting] = useState(null);
  const [note, setNote] = useState("");

  const verify = async (u) => {
    setBusy(u.id);
    try {
      const res = await base44.functions.invoke("resolveVerification", { user_id: u.id, decision: "verify" });
      if (res.data?.error) { toast.error(res.data.error); return; }
      logAdminAction("user.verify", { targetType: "profiles", targetId: u.id, details: u.email });
      toast.success(v.approved);
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy("");
    }
  };

  const confirmReject = async () => {
    if (!rejecting) return;
    setBusy(rejecting.id);
    try {
      const res = await base44.functions.invoke("resolveVerification", { user_id: rejecting.id, decision: "reject", note });
      if (res.data?.error) { toast.error(res.data.error); return; }
      logAdminAction("user.verify_reject", { targetType: "profiles", targetId: rejecting.id, details: note });
      toast.success(v.rejected);
      setRejecting(null); setNote("");
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy("");
    }
  };

  const startReject = (u) => { setRejecting(u); setNote(""); };
  const emptyText = search ? v.noMatch
    : tab === "verified" ? v.emptyVerified
    : tab === "rejected" ? v.emptyRejected
    : v.empty;

  return (
    // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
    <div className="space-y-3 admin-fill">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] max-w-sm flex-1">
          <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={v.search} aria-label={v.search} className="h-9 rounded-lg ps-9" />
        </div>
        <div role="group" aria-label={v.colStatus} className="flex flex-wrap gap-2">
          {TABS.map((id) => (
            <Button key={id} size="sm" variant={tab === id ? "default" : "outline"} aria-pressed={tab === id} onClick={() => setTab(id)}>
              {id === "all" ? v.filterAll : v.status[id]} <span className="tabular-nums opacity-70">{counts?.[id] ?? "—"}</span>
            </Button>
          ))}
        </div>
        <p className="ms-auto hidden max-w-md items-center gap-1.5 text-xs text-muted-foreground lg:flex">
          <Info className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {v.waitingHint}
        </p>
      </div>

      <div className={cn("admin-table-card overflow-hidden rounded-2xl border border-border bg-card", table.isPlaceholderData && "opacity-60")}>
        <div className="admin-table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="text-start">{v.colMember}</th>
                <th className="text-start">{v.colStatus}</th>
                <th className="hidden text-start md:table-cell">{v.colDate}</th>
                <th className="hidden text-start lg:table-cell">{v.colNote}</th>
                <th className="text-end">{t.admin.actions}</th>
              </tr>
            </thead>
            <tbody>
              {table.isPending ? null : table.error ? (
                <tr>
                  <td colSpan={5} className="p-10 text-center text-muted-foreground">
                    <p className="mb-3">{v.loadError}</p>
                    <Button variant="outline" size="sm" onClick={() => table.refetch()}>{v.retry}</Button>
                  </td>
                </tr>
              ) : !table.rows.length ? (
                <tr>
                  <td colSpan={5} className="p-10 text-center text-muted-foreground">
                    <UserCheck className="mx-auto mb-3 h-8 w-8 opacity-30" aria-hidden="true" />
                    {emptyText}
                  </td>
                </tr>
              ) : table.rows.map((u) => {
                const who = u.full_name || u.email;
                const rowBusy = busy === u.id;
                return (
                  <tr key={u.id} className="hover:bg-secondary/30">
                    <td className="w-full max-w-0">
                      <p className="truncate font-medium">{u.full_name || "—"}</p>
                      <p className="truncate text-xs text-muted-foreground">{u.email}</p>
                    </td>
                    <td>
                      <span className={cn("inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold", STATUS_CLS[u.verification_status] || "bg-secondary")}>
                        {v.status[u.verification_status] || u.verification_status || "—"}
                      </span>
                    </td>
                    <td className="hidden whitespace-nowrap text-muted-foreground md:table-cell">
                      {u.created_date ? new Date(u.created_date).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "—"}
                    </td>
                    <td className="hidden text-muted-foreground lg:table-cell">
                      <p className="max-w-[260px] truncate" title={u.verification_note || undefined}>{u.verification_note || "—"}</p>
                    </td>
                    <td className="text-end">
                      <div className="flex items-center justify-end gap-2">
                        {u.verification_status !== "verified" && (
                          <Button size="sm" disabled={!!busy} onClick={() => verify(u)} aria-label={`${v.approve} ${who}`} className="gap-1.5 px-3 text-xs">
                            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />{rowBusy ? t.admin.saving : v.approve}
                          </Button>
                        )}
                        {u.verification_status !== "rejected" && (
                          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => startReject(u)} aria-label={`${v.reject} ${who}`} className="gap-1.5 px-3 text-xs">
                            <X className="h-3.5 w-3.5" aria-hidden="true" />{v.reject}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <AdminPagination {...table.pagination} />
      </div>

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent size="sm">
          <DialogForm onSubmit={(e) => { e.preventDefault(); confirmReject(); }}>
            <DialogHeader>
              <DialogTitle>{v.reject}</DialogTitle>
              <DialogDescription>{format(v.rejectHint, { name: rejecting?.full_name || rejecting?.email || "" })}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor="verify-reject-f1">{v.note}</Label>
              <Input id="verify-reject-f1" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button variant="destructive" type="submit" disabled={!!busy}>{v.reject}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>
    </div>
  );
}
