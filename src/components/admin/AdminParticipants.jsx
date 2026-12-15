import React, { useEffect, useState, useCallback, useMemo } from "react";
import { Search, PauseCircle, PlayCircle, Gift } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStaffCan, adminUserListQuery, adminUserCountriesQuery, fetchAdminUserIds, ADMIN_USER_LIST_KEY, adminLookups, warmAdmin } from "@/lib/queries/admin";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import ParticipantDetailDialog from "@/components/admin/ParticipantDetailDialog";
import ParticipantActions, { ParticipantMenu } from "@/components/admin/ParticipantActions";
import AdminPagination from "@/components/admin/AdminPagination";
import { ColumnsMenu, SortHeader, useTableColumns } from "@/components/admin/AdminColumns";
import DateRangeBar, { rangeFor } from "@/components/admin/DateRangeBar";


const statusStyle = {
  pending: "bg-warning/15 text-warning",
  verified: "bg-success/15 text-success",
  rejected: "bg-destructive/15 text-destructive"
};

const NONE = [];
const NO_MAP = {};

/** Route loader: the first page of participants and the staff profile. */
export const prefetch = (qc) => warmAdmin(qc, adminUserListQuery(), adminLookups.me());

export default function AdminParticipants() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const can = useStaffCan();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [countryFilter, setCountryFilter] = useState("all");
  // Registration date range (Today, This week, Custom...); "all" by default.
  const [range, setRange] = useState(() => rangeFor("all"));
  const fromIso = range.from ? range.from.toISOString() : "";
  const toIso = range.to ? range.to.toISOString() : "";
  const { data: countries = NONE } = useQuery(adminUserCountriesQuery());
  // Server-side column sort ("email" / "-email"); "" = newest first.
  const [sort, setSort] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const search = useDebouncedValue(query.trim());
  useEffect(() => { setPage(1); }, [search, statusFilter, countryFilter, fromIso, toIso, pageSize, sort]);

  // Search, filters and paging all run on the server (listUsers).
  const listParams = { page, pageSize, search, status: statusFilter, ...(countryFilter !== "all" ? { country: countryFilter } : {}), ...(fromIso ? { from: fromIso } : {}), ...(toIso ? { to: toIso } : {}), ...(sort ? { sort } : {}) };
  const usersQuery = useQuery(adminUserListQuery(listParams));
  const visible = usersQuery.data?.users ?? NONE;
  const total = usersQuery.data?.total ?? 0;
  const loading = usersQuery.isPending;
  // Optimistic edits go straight into the cached page.
  const setUsers = (update) =>
    qc.setQueryData(adminUserListQuery(listParams).queryKey, (prev) => (prev ? { ...prev, users: update(prev.users) } : prev));
  const noteCounts = useMemo(() => {
    const counts = {};
    (usersQuery.data?.notes || []).forEach((n) => { counts[n.user_id] = (counts[n.user_id] || 0) + 1; });
    return counts;
  }, [usersQuery.data]);
  const [selected, setSelected] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const [action, setAction] = useState(null);
  const canGrant = can("credits.grant");

  const load = useCallback(() => qc.invalidateQueries({ queryKey: ADMIN_USER_LIST_KEY }), [qc]);

  const togglePause = async (u) => {
    setBusyId(u.id);
    try {
      const res = await base44.functions.invoke("pauseUser", { user_id: u.id, pause: !u.paused });
      if (res.data?.error) throw new Error(res.data.error);
      toast.success(u.paused ? t.admin.users.unpaused : t.admin.users.paused);
      setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, paused: !u.paused } : x)));
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusyId(null);
    }
  };

  // ---- bulk selection + free bid grant ----
  const [picked, setPicked] = useState(() => new Set());
  const [auctions, setAuctions] = useState([]);
  const [bulkAuction, setBulkAuction] = useState("");
  const [bulkCount, setBulkCount] = useState("1");
  const [granting, setGranting] = useState(false);

  useEffect(() => {
    base44.entities.Auction.listFields("id,title,status,mode,round", "-created_date", 200)
      .then((rows) => setAuctions(rows || []))
      .catch(() => {});
  }, []);

  const toggleOne = (id) => setPicked((prev) => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
  const allVisiblePicked = visible.length > 0 && visible.every((u) => picked.has(u.id));
  const toggleAllVisible = () => setPicked((prev) => {
    const next = new Set(prev);
    if (allVisiblePicked) visible.forEach((u) => next.delete(u.id));
    else visible.forEach((u) => next.add(u.id));
    return next;
  });
  // Every match across all pages, fetched as ids only.
  const selectAllFiltered = async () => {
    try {
      const ids = await fetchAdminUserIds({ search, status: statusFilter, country: countryFilter, from: fromIso, to: toIso });
      setPicked(new Set(ids));
    } catch (e) {
      toast.error(e.message || "Error");
    }
  };

  const grantFreeBids = async () => {
    if (!bulkAuction) { toast.error(t.admin.participants.bulk.needAuction); return; }
    const count = Math.max(1, Math.floor(Number(bulkCount) || 1));
    setGranting(true);
    try {
      const res = await base44.functions.invoke("grantBidCredits", {
        auction_id: bulkAuction,
        user_ids: [...picked],
        count
      });
      if (res.data?.error) throw new Error(res.data.error);
      toast.success(`${t.admin.participants.bulk.granted} (${picked.size} × ${count})`);
      setPicked(new Set());
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setGranting(false);
    }
  };



  const st = t.admin.participants;
  const vSt = t.admin.verification.status;
  // Columns staff can hide / reorder (saved per browser). sortKey = server sort.
  const columnDefs = useMemo(() => [
    { id: "name", label: st.colName, sortKey: "full_name" },
    { id: "email", label: st.colEmail, sortKey: "email" },
    { id: "phone", label: st.colPhone, sortKey: "phone" },
    { id: "country", label: st.colCountry, sortKey: "country" },
    { id: "ip", label: st.colIp },
    { id: "registered", label: st.colRegistered, sortKey: "created_date" },
    { id: "status", label: st.colStatus, sortKey: "verification_status" },
    { id: "notes", label: st.colNotes },
  ], [st]);
  const table = useTableColumns("admin.participants.columns", columnDefs);

  if (loading) return null;

  const cell = (id, u) => {
    const v = u.verification_status || "pending";
    switch (id) {
      case "name": return <td key={id} className="px-4 py-3 font-medium whitespace-nowrap">{u.full_name || u.email?.split("@")[0] || "—"}</td>;
      case "email": return <td key={id} className="px-4 py-3 text-muted-foreground truncate max-w-[220px]">{u.email || "—"}</td>;
      case "phone": return <td key={id} className="px-4 py-3 text-muted-foreground whitespace-nowrap">{u.phone || "—"}</td>;
      case "country": return <td key={id} className="px-4 py-3 text-muted-foreground whitespace-nowrap">{u.country || "—"}</td>;
      case "ip": return <td key={id} className="px-4 py-3 text-muted-foreground font-mono text-xs whitespace-nowrap">{u.ip || "—"}</td>;
      case "registered": return <td key={id} className="px-4 py-3 text-muted-foreground whitespace-nowrap">{u.created_date ? new Date(u.created_date).toLocaleDateString("en-GB") : "—"}</td>;
      case "status": return (
        <td key={id} className="px-4 py-3">
          <div className="flex items-center gap-1.5 whitespace-nowrap">
            <span className={cn("inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full", statusStyle[v])}>{vSt[v]}</span>
            {u.paused && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-destructive/15 text-destructive">
                <PauseCircle className="w-3 h-3" />{t.admin.users.pausedBadge}
              </span>
            )}
          </div>
        </td>
      );
      case "notes": return <td key={id} className="px-4 py-3 text-muted-foreground">{noteCounts[u.id] ? `${noteCounts[u.id]}` : "—"}</td>;
      default: return null;
    }
  };

  return (
    <div className="space-y-3 admin-fill">
      {/* Sticky toolbar: date range on top, search + filters under it. */}
      <div className="admin-page-header space-y-2">
      <DateRangeBar value={range} onChange={setRange} onRefresh={load} refreshing={usersQuery.isFetching} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={st.search} className="h-9 rounded-lg ps-9" />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger size="sm" className="w-[180px]"><SelectValue placeholder={st.filterStatus} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{st.all}</SelectItem>
            <SelectItem value="pending">{vSt.pending}</SelectItem>
            <SelectItem value="verified">{vSt.verified}</SelectItem>
            <SelectItem value="rejected">{vSt.rejected}</SelectItem>
          </SelectContent>
        </Select>
        <Select value={countryFilter} onValueChange={setCountryFilter}>
          <SelectTrigger size="sm" className="w-[180px]"><SelectValue placeholder={st.colCountry} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{"All countries"}</SelectItem>
            {countries.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="ms-auto"><ColumnsMenu table={table} /></div>
      </div>
      </div>

      {canGrant && picked.size > 0 && (
        <div className="rounded-2xl border border-primary/30 bg-primary/5 p-3 flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold px-1">{picked.size} {st.bulk.selected}</span>
          <Button size="sm" variant="ghost" onClick={selectAllFiltered}>{st.bulk.selectAll} ({total})</Button>
          <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>{st.bulk.clear}</Button>
          <div className="flex-1" />
          <Select value={bulkAuction} onValueChange={setBulkAuction}>
            <SelectTrigger size="sm" className="w-[240px]"><SelectValue placeholder={st.bulk.pickAuction} /></SelectTrigger>
            <SelectContent>
              {auctions.map((a) => (
                <SelectItem key={a.id} value={a.id}>{a.title} — {a.status}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type="number" min="1" max="100" value={bulkCount}
            onChange={(e) => setBulkCount(e.target.value)}
            className="h-9 w-20 rounded-lg" aria-label={st.bulk.bids}
          />
          <Button size="sm" disabled={granting} onClick={grantFreeBids} className="gap-1.5 px-4 text-xs">
            <Gift className="w-3.5 h-3.5" />{granting ? st.bulk.granting : st.bulk.grant}
          </Button>
        </div>
      )}

      {total === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-12 text-center text-muted-foreground">{st.empty}</div>
      ) : (
        <div className={cn("admin-table-card min-w-0 max-w-full rounded-2xl border border-border bg-card overflow-hidden", usersQuery.isPlaceholderData && "opacity-60")}>
          {/* Ten columns don't fit narrow screens: the table keeps a minimum
              width and scrolls sideways inside the card instead of squashing. */}
          <div className="admin-table-scroll overflow-x-auto overscroll-x-contain">
            <table className={cn("w-full text-sm [&_th]:whitespace-nowrap", table.columns.length > 5 ? "min-w-[1100px]" : "min-w-[760px]")}>
              <thead className="bg-secondary/50 text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 w-10">
                    <Checkbox checked={allVisiblePicked} onCheckedChange={toggleAllVisible} aria-label={st.bulk.selectAll} />
                  </th>
                  {table.columns.map((c) => (
                    <SortHeader key={c.id} label={c.label} sortKey={c.sortKey} sort={sort} onSort={setSort} />
                  ))}
                  <th className="text-end font-medium px-4 py-3">{st.colActions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((u) => {
                  return (
                    <tr key={u.id} className={cn("hover:bg-secondary/30", picked.has(u.id) && "bg-primary/5")}>
                      <td className="px-4 py-3">
                        <Checkbox checked={picked.has(u.id)} onCheckedChange={() => toggleOne(u.id)} aria-label={u.email || u.id} />
                      </td>
                      {table.columns.map((c) => cell(c.id, u))}
                      <td className="px-4 py-3 text-end">
                        <div className="flex items-center justify-end gap-2">
                          {can("users.suspend") && <Button
                            size="sm"
                            variant={u.paused ? "outline" : "destructive"}
                            disabled={busyId === u.id}
                            onClick={() => togglePause(u)}
                            className="gap-1.5"
                          >
                            {u.paused ? <PlayCircle className="w-4 h-4" /> : <PauseCircle className="w-4 h-4" />}
                            {u.paused ? t.admin.users.unpause : t.admin.users.pause}
                          </Button>}
                          <Button size="sm" onClick={() => setSelected(u)}>{st.actions}</Button>
                          <ParticipantMenu user={u} onAction={setAction} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <AdminPagination
            page={page} pageSize={pageSize} total={total}
            onPage={setPage} onPageSize={setPageSize}
          />
        </div>
      )}

      <ParticipantDetailDialog
        participant={selected}
        open={!!selected}
        onOpenChange={(o) => !o && setSelected(null)}
        onUpdate={load}
      />
      <ParticipantActions current={action} onClose={() => setAction(null)} onSaved={load} />
    </div>
  );
}