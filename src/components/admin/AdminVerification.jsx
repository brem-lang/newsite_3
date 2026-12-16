import React, { useState } from "react";
import { Search, UserCheck, ShieldCheck, X } from "lucide-react";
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
// the database). This page is for the exceptions.
// Members only (staff accounts are never verified); paged and counted on the server.
const QUEUE = { status: ["pending"] };
const REVIEWED = { status: ["verified", "rejected"] };
const COUNTS = {};

/** Route loader: the stat counts and the first page of each list. */
export const prefetch = (qc) =>
  warmAdmin(
    qc,
    adminUserStatusCountsQuery(COUNTS),
    adminUserListQuery({ ...QUEUE, page: 1, pageSize: 25 }),
    adminUserListQuery({ ...REVIEWED, page: 1, pageSize: 25 }),
  );

export default function AdminVerification() {
  const { t, format } = useI18n();
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query.trim());
  const queueTable = useAdminUserPage(QUEUE);
  const reviewedTable = useAdminUserPage({ ...REVIEWED, search });
  const countsQuery = useQuery(adminUserStatusCountsQuery(COUNTS));
  const loading = queueTable.isPending || countsQuery.isPending;
  // Refreshes both lists, the counts, and the Participants table.
  const load = () => qc.invalidateQueries({ queryKey: ADMIN_USER_LIST_KEY });
  const [busy, setBusy] = useState("");
  const [rejecting, setRejecting] = useState(null);
  const [note, setNote] = useState("");


  const verify = async (u) => {
    setBusy(u.id + "v");
    try {
      const res = await base44.functions.invoke("resolveVerification", { user_id: u.id, decision: "verify" });
      if (res.data?.error) { toast.error(res.data.error); return; }
      logAdminAction("user.verify", { targetType: "profiles", targetId: u.id, details: u.email });
      toast.success(t.admin.verification.approved);
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy("");
    }
  };

  const confirmReject = async () => {
    if (!rejecting) return;
    setBusy(rejecting.id + "r");
    try {
      const res = await base44.functions.invoke("resolveVerification", { user_id: rejecting.id, decision: "reject", note });
      if (res.data?.error) { toast.error(res.data.error); return; }
      logAdminAction("user.verify_reject", { targetType: "profiles", targetId: rejecting.id, details: note });
      toast.success(t.admin.verification.rejected);
      setRejecting(null); setNote("");
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy("");
    }
  };

  if (loading) return null;

  const queue = queueTable.rows;
  const reviewed = reviewedTable.rows;
  const stats = countsQuery.data || { pending: 0, verified: 0, rejected: 0 };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-3">
        <Stat label={t.admin.verification.status.pending} value={stats.pending} cls="text-warning" />
        <Stat label={t.admin.verification.status.verified} value={stats.verified} cls="text-success" />
        <Stat label={t.admin.verification.status.rejected} value={stats.rejected} cls="text-destructive" />
      </div>

      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="p-5 border-b border-border">
          <h3 className="flex items-center gap-2 font-heading text-lg font-semibold">
            <UserCheck className="w-4 h-4 text-warning" aria-hidden="true" /> {t.admin.verification.waiting}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">{t.admin.verification.waitingHint}</p>
        </div>
        {queueTable.total === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">{t.admin.verification.empty}</div>
        ) : (
          <div className="admin-table-scroll">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-muted-foreground">
                <tr>
                  <th className="text-start font-medium px-4 py-3">{t.admin.verification.colName}</th>
                  <th className="text-start font-medium px-4 py-3">{t.admin.verification.colEmail}</th>
                  <th className="text-start font-medium px-4 py-3 hidden sm:table-cell">{t.admin.verification.colDate}</th>
                  <th className="text-end font-medium px-4 py-3">{t.admin.actions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {queue.map((u) => (
                  <tr key={u.id} className="hover:bg-secondary/30">
                    <td className="px-4 py-3 font-medium">{u.full_name || "—"}</td>
                    <td className="px-4 py-3">{u.email}</td>
                    <td className="px-4 py-3 hidden sm:table-cell text-muted-foreground">{new Date(u.created_date).toLocaleDateString("en-GB")}</td>
                    <td className="px-4 py-3 text-end">
                      <div className="flex items-center justify-end gap-2">
                        <Button size="sm" disabled={!!busy} onClick={() => verify(u)} className="gap-1"><ShieldCheck className="w-3.5 h-3.5" />{t.admin.verification.approve}</Button>
                        <Button size="sm" variant="outline" disabled={!!busy} onClick={() => { setRejecting(u); setNote(""); }} className="gap-1"><X className="w-3.5 h-3.5" />{t.admin.verification.reject}</Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {queueTable.total > 0 && <AdminPagination {...queueTable.pagination} />}
      </div>

      {(reviewedTable.total > 0 || query) && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-heading text-lg font-semibold text-muted-foreground">{t.admin.verification.recent}</h3>
            <div className="relative w-full sm:w-72">
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.admin.verification.search} aria-label={t.admin.verification.search} className="h-9 rounded-lg ps-9" />
            </div>
          </div>
          <div className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="admin-table-scroll">
              <table className="w-full text-sm">
                <thead className="bg-secondary/50 text-muted-foreground">
                  <tr>
                    <th className="text-start font-medium px-4 py-3">{t.admin.verification.colName}</th>
                    <th className="text-start font-medium px-4 py-3">{t.admin.verification.colEmail}</th>
                    <th className="text-start font-medium px-4 py-3">{t.admin.verification.colStatus}</th>
                    <th className="text-start font-medium px-4 py-3 hidden sm:table-cell">{t.admin.verification.note}</th>
                    <th className="text-end font-medium px-4 py-3">{t.admin.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {reviewed.length === 0 && (
                    <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">{t.admin.verification.noMatch}</td></tr>
                  )}
                  {reviewed.map((u) => (
                    <tr key={u.id} className="hover:bg-secondary/30">
                      <td className="px-4 py-3 font-medium">{u.full_name || "—"}</td>
                      <td className="px-4 py-3">{u.email}</td>
                      <td className="px-4 py-3"><span className={cn("inline-block text-xs font-semibold rounded-full px-2.5 py-1", STATUS_CLS[u.verification_status])}>{t.admin.verification.status[u.verification_status]}</span></td>
                      <td className="px-4 py-3 hidden sm:table-cell text-muted-foreground">{u.verification_note || "—"}</td>
                      <td className="px-4 py-3 text-end">
                        {u.verification_status === "verified" ? (
                          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => { setRejecting(u); setNote(""); }} aria-label={`${t.admin.verification.reject} ${u.full_name || u.email}`} className="gap-1"><X className="w-3.5 h-3.5" />{t.admin.verification.reject}</Button>
                        ) : (
                          <Button size="sm" disabled={!!busy} onClick={() => verify(u)} aria-label={`${t.admin.verification.approve} ${u.full_name || u.email}`} className="gap-1"><ShieldCheck className="w-3.5 h-3.5" />{t.admin.verification.approve}</Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <AdminPagination {...reviewedTable.pagination} />
          </div>
        </div>
      )}

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent size="sm">
          <DialogForm onSubmit={(e) => { e.preventDefault(); confirmReject(); }}>
            <DialogHeader>
              <DialogTitle>{t.admin.verification.reject}</DialogTitle>
              <DialogDescription>{format(t.admin.verification.rejectHint, { name: rejecting?.full_name || rejecting?.email || "" })}</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor="verify-reject-f1">{t.admin.verification.note}</Label>
              <Input id="verify-reject-f1" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">{t.admin.cancel}</Button></DialogClose>
              <Button variant="destructive" type="submit" disabled={!!busy}>{t.admin.verification.reject}</Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value, cls }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("font-heading text-2xl font-bold mt-1", cls)}>{value}</p>
    </div>
  );
}