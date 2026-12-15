import React, { useEffect, useState, useCallback, useMemo } from "react";
import { Plus, Pencil, Trash2, Clock, Star, Trophy, Users, Flame, CheckCircle2, Search, Download, FileText, BarChart3, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, RefreshCw, Play, Square, RotateCcw, Archive, Ban } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAdminData, useAdminPage, adminPageQuery, firstPage, useAdminUserMap, useAdminUsersByIds, adminSection, auctionCountsQuery, endedAuctionsQuery, fetchEndedAuctions, warmAdmin, adminLookups } from "@/lib/queries/admin";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import { adminKeys } from "@/lib/queries/keys";
import { logAdminAction } from "@/lib/adminAudit";
import { useI18n } from "@/lib/i18n";
import { formatDuration } from "@/lib/auction";
import { adminStatus, allowedStatuses, actionFor, canDelete, runLifecycle, LifecycleConflict, cancelAuction, cancelConfirm, endedMessage } from "@/lib/auctionLifecycle";
import AuctionFormDialog from "@/components/admin/AuctionFormDialog";
import AuctionBidsLog from "@/components/admin/AuctionBidsLog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import TestBadge from "@/components/admin/TestBadge";
import { cn } from "@/lib/utils";
import { MAX_HOME_SLOTS, compareFeatured } from "@/lib/homeShowcase";
import SelectField from "@/components/ui/select-field";
import AdminPagination from "@/components/admin/AdminPagination";

import { formatMoney } from "@/lib/currency";
const statusStyles = {
  open: "bg-success/10 text-success",
  live: "bg-destructive/10 text-destructive",
  ended: "bg-muted text-muted-foreground",
  voided: "bg-warning/10 text-warning",
  voiding: "bg-warning/10 text-warning",
  archived: "bg-muted text-muted-foreground"
};

const NO_AUCTIONS = [];

const NO_TOTALS = { seats: 0, entry: 0, bidRev: 0, total: 0, maxTotal: 0 };
const NO_COUNTS = { ended: 0, archived: 0, nonArchived: 0, revenue: 0 };

/**
 * The working set: every auction that is not ended or archived (open, live,
 * scheduled, voided). Ended and archived auctions grow without bound, so their
 * tabs page on the server instead (EndedAuctions / admin_ended_auctions).
 */
const loadSection = async () =>
  (await base44.entities.Auction.page({ notIn: { status: ["ended", "archived"] }, sort: "-created_date", pageSize: 1000 })).rows;
const activeQuery = () => adminSection(adminKeys.auctionsActive(), loadSection);

/**
 * The "All" tab (labelled Total): every non-archived auction, ended ones
 * included, paged in Postgres so the table matches the Total count.
 */
const ALL_FILTERS = { notIn: { status: ["archived"] }, sort: "-created_date" };
const allFirstPage = () => adminPageQuery("Auction", adminKeys.auctionsAllPage(firstPage(ALL_FILTERS)), firstPage(ALL_FILTERS));

/** Route loader: everything this panel paints, before it opens. */
export const prefetch = (qc) => warmAdmin(qc, activeQuery(), allFirstPage(), auctionCountsQuery(), adminLookups.users());

export default function AdminAuctions() {
  const { t, format } = useI18n();
  const askConfirm = useConfirm();
  const qc = useQueryClient();
  const { data: auctions = NO_AUCTIONS, isPending: loading, queryKey } = useAdminData(adminKeys.auctionsActive(), loadSection);
  const { data: counts = NO_COUNTS } = useQuery(auctionCountsQuery());
  // Covers the working set, counts, ended/archived pages and the shared lookup.
  const load = useCallback(() => qc.invalidateQueries({ queryKey: adminKeys.auctionsAll() }), [qc]);
  // Optimistic edits write straight into the cache; load() re-reads after.
  const setAuctions = (update) => qc.setQueryData(queryKey, (prev = []) => update(prev));
  const users = useAdminUserMap();
  const [view, setView] = useState("all");
  const allPage = useAdminPage("Auction", adminKeys.auctionsAllPage, ALL_FILTERS);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [changingId, setChangingId] = useState(null);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);


  const handleDelete = async (auction) => {
    if (!(await askConfirm({ title: t.admin.confirm.deleteAuction, description: t.admin.confirm.cannotUndo, confirmLabel: t.admin.confirm.delete, destructive: true }))) return;
    try {
      await base44.entities.Auction.delete(auction.id);
      logAdminAction("auction.delete", { targetType: "auction", targetId: auction.id, details: auction.title });
      toast.success(t.admin.deleted);
      load();
    } catch (e) {
      toast.error(e.message || "Error");
    }
  };

  const MAX_FEATURED = MAX_HOME_SLOTS;
  // Only auctions that can actually surface on home count toward the slots.
  // Sorted by stored order (ties: newest first) so duplicate or missing numbers
  // from older edits still give one stable sequence; positions are 1..n of this list.
  const featuredList = auctions
    .filter((a) => a.featured && !["ended", "voided", "voiding", "archived"].includes(a.status))
    .sort((a, b) => compareFeatured(a, b) || new Date(b.created_date || 0) - new Date(a.created_date || 0));
  const positionOf = (auction) => featuredList.findIndex((a) => a.id === auction.id) + 1;

  /**
   * Saves a new highlight sequence: every listed auction gets featured_order
   * 1..n, and `unstar` (if given) is cleared. Only rows whose stored values
   * change are written, so the numbers never drift, repeat or leave gaps.
   */
  const saveFeatured = async (ordered, { unstar = null, star = null } = {}) => {
    const patches = new Map();
    ordered.forEach((a, i) => {
      if (!a.featured || a.featured_order !== i + 1) patches.set(a.id, { featured: true, featured_order: i + 1 });
    });
    if (unstar) patches.set(unstar.id, { featured: false, featured_order: 0 });
    setAuctions((prev) => prev.map((x) => (patches.has(x.id) ? { ...x, ...patches.get(x.id) } : x)));
    try {
      await Promise.all([...patches].map(([id, patch]) => base44.entities.Auction.update(id, patch)));
      if (star) {
        logAdminAction("auction.feature", { targetType: "auction", targetId: star.id, details: star.title });
        toast.success(t.admin.featuredOn);
      } else if (unstar) {
        logAdminAction("auction.unfeature", { targetType: "auction", targetId: unstar.id, details: unstar.title });
        toast.success(t.admin.featuredOff);
      }
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      load();
    }
  };

  const toggleFeatured = (auction) => {
    if (auction.featured) {
      return saveFeatured(featuredList.filter((a) => a.id !== auction.id), { unstar: auction });
    }
    if (featuredList.length >= MAX_FEATURED) {
      toast.error(t.admin.featuredLimit);
      return;
    }
    return saveFeatured([...featuredList, auction], { star: auction });
  };

  /** Puts a starred auction at position `to` (1-based); the others shift to make room. */
  const setFeaturedPosition = async (auction, to) => {
    const from = positionOf(auction);
    const target = Math.min(Math.max(1, Number(to) || 1), featuredList.length);
    if (from < 1 || target === from) return;
    const reordered = featuredList.filter((a) => a.id !== auction.id);
    reordered.splice(target - 1, 0, auction);
    await saveFeatured(reordered);
    logAdminAction("auction.reorder", { targetType: "auction", targetId: auction.id, details: `${auction.title} → #${target}` });
  };

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (a) => { setEditing(a); setDialogOpen(true); };

  const L = t.admin.lifecycle;
  const statusLabel = {
    open: t.auction.statusOpen,
    live: t.auction.statusLive,
    ended: t.auction.statusEnded,
    voided: L.voided,
    voiding: L.voided,
    archived: L.archived
  };

  // The current status reads as itself; every other option reads as its action.
  const moveLabel = (auction, to) => {
    if (to === auction.status) return statusLabel[to];
    return {
      startAuction: t.admin.confirm.startLabel,
      closeAuction: t.admin.live?.endNow || t.admin.confirm.closeLabel,
      voidAuction: L.cancel,
      relaunchAuction: L.relaunch,
      archiveAuction: L.archive
    }[actionFor(auction.status, to)] || statusLabel[to];
  };

  /**
   * One status move through its server action (startAuction, closeAuction,
   * relaunchAuction, archiveAuction). Each asks first; a 409 means someone
   * else moved the auction already, so the list is refreshed.
   */
  /** Cancel an open or live auction: no winner, everyone refunded in full. */
  const cancelOne = async (auction) => {
    const reason = await askConfirm(cancelConfirm(t, auction.title));
    if (reason === false) return;
    setChangingId(auction.id);
    try {
      await cancelAuction(auction.id, reason);
      toast.success(L.cancelled);
    } catch (e) {
      toast.error(e instanceof LifecycleConflict ? `${e.message} ${L.conflict}` : e.message || "Error");
    } finally {
      setChangingId(null);
      load();
    }
  };

  const transition = async (auction, to) => {
    const action = actionFor(auction.status, to);
    if (!action) return;
    const confirmFor = {
      startAuction: { title: format(t.admin.confirm.startTitle, { title: auction.title }), description: t.admin.confirm.startDesc, confirmLabel: t.admin.confirm.startLabel },
      closeAuction: { title: format(t.admin.confirm.closeTitle, { title: auction.title }), description: t.admin.confirm.closeDesc, confirmLabel: t.admin.confirm.closeLabel, destructive: true },
      voidAuction: cancelConfirm(t, auction.title),
      relaunchAuction: { title: format(t.admin.confirm.relaunchTitle, { title: auction.title }), description: format(t.admin.confirm.relaunchDesc, { round: Number(auction.round || 1) + 1 }), confirmLabel: t.admin.confirm.relaunchLabel },
      archiveAuction: { title: format(t.admin.confirm.archiveTitle, { title: auction.title }), description: t.admin.confirm.archiveDesc, confirmLabel: t.admin.confirm.archiveLabel }
    }[action];
    const answer = await askConfirm(confirmFor);
    if (answer === false) return;
    setChangingId(auction.id);
    try {
      const result = await runLifecycle(action, auction.id, action === "voidAuction" && typeof answer === "string" && answer ? { reason: answer } : {});
      const done = { startAuction: L.started, closeAuction: L.ended, voidAuction: L.cancelled, relaunchAuction: L.relaunched, archiveAuction: L.archivedDone }[action];
      toast.success(action === "closeAuction" ? endedMessage(t, result, done) : done);
    } catch (e) {
      toast.error(e instanceof LifecycleConflict ? `${e.message} ${L.conflict}` : e.message || "Error");
    } finally {
      setChangingId(null);
      load();
    }
  };

  if (loading) return null;

  const byStatus = (s) => auctions.filter((a) => adminStatus(a, now) === s);
  const liveAuctions = byStatus("live");
  const openAuctions = byStatus("open");
  // Totals come from Postgres so they cover every auction, not just loaded rows.
  const stats = {
    total: counts.nonArchived,
    open: openAuctions.length,
    live: liveAuctions.length,
    ended: counts.ended,
    archived: counts.archived,
    revenue: counts.revenue
  };
  const statCards = [
    { label: t.admin.stats.total, value: stats.total },
    { label: t.admin.stats.open, value: stats.open },
    { label: t.admin.stats.live, value: stats.live },
    { label: t.admin.stats.ended, value: stats.ended },
    { label: t.admin.revenue, value: formatMoney(stats.revenue) }
  ];
  const tabs = [
    { value: "all", label: t.admin.stats.total, count: stats.total },
    { value: "open", label: t.auction.statusOpen, count: stats.open },
    { value: "live", label: t.auction.statusLive, count: stats.live },
    { value: "ended", label: t.auction.statusEnded, count: stats.ended },
    { value: "archived", label: L.archived, count: stats.archived }
  ];
  const rows = view === "all" ? allPage.rows : byStatus(view);

  // Highlighted count: sits in the table footer, next to the item count.
  const featuredBadge = (
    <span className="inline-flex items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1.5 font-semibold rounded-full bg-primary/10 text-primary px-2.5 py-1">
        <Star className="w-3.5 h-3.5 fill-current" />
        {t.admin.featuredCount}: {featuredList.length}/{MAX_FEATURED}
      </span>
      {featuredList.length === 0 && <span className="text-muted-foreground">{t.admin.featuredFallback}</span>}
    </span>
  );

  return (
    <div className="space-y-6 admin-fill">
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {statCards.map((s, i) => (
          <div key={i} className="native-panel rounded-2xl p-4">
            <p className="text-xs text-muted-foreground">{s.label}</p>
            <p className="font-heading text-2xl font-bold mt-1">{s.value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((tab) => (
          <Button
            key={tab.value}
            type="button"
            variant={view === tab.value ? "cyan" : "outline"}
            size="sm"
            onClick={() => setView(tab.value)}
            className={cn(
              "px-4 text-xs",
              view !== tab.value && "text-muted-foreground"
            )}
          >
            {tab.label} <span className="opacity-70">({tab.count})</span>
          </Button>
        ))}
        <Button type="button" size="sm" onClick={openNew} className="gold-button ms-auto gap-1.5 px-4 text-xs">
          <Plus className="w-3.5 h-3.5" /> {t.admin.new}
        </Button>
      </div>

      {view === "ended" || view === "archived" ? (
        <EndedAuctions
          key={view}
          statuses={view === "archived" ? ARCHIVED_STATUSES : ENDED_STATUSES}
          users={users}
          t={t}
          onEdit={openEdit}
          onTransition={view === "archived" ? null : transition}
          busyId={changingId}
          onReload={load}
        />
      ) : (
      <div className="admin-table-card native-panel rounded-2xl overflow-hidden">
        <div className="admin-table-scroll">
          <table className="w-full text-sm">
            <thead className="bg-accent/10 text-accent">
              <tr>
                <th className="text-start font-medium px-4 py-3">{t.admin.fields.title}</th>
                <th className="text-center font-medium px-4 py-3">{t.admin.home}</th>
                <th className="text-start font-medium px-4 py-3">{t.admin.fields.status}</th>
                <th className="text-start font-medium px-4 py-3 hidden sm:table-cell">{t.admin.revenue?.productCost || "Product cost"}</th>
                <th className="text-start font-medium px-4 py-3">{t.admin.fields?.targetPrice || "Selling price"}</th>
                <th className="text-start font-medium px-4 py-3 hidden sm:table-cell">{t.admin.subs}</th>
                <th className="text-start font-medium px-4 py-3 hidden md:table-cell">{t.admin.fields?.bidsPerParticipant || "Numbers/user"}</th>
                <th className="text-start font-medium px-4 py-3 hidden md:table-cell">{t.auction.duration}</th>
                <th className="text-end font-medium px-4 py-3">{t.admin.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.length === 0 ? (
                <tr><td colSpan={9} className="text-center text-muted-foreground py-10">{t.home.empty}</td></tr>
              ) : rows.map((a) => {
                const status = adminStatus(a, now);
                const moves = allowedStatuses(a.status);
                const filled = a.subscriber_ids?.length || 0;
                return (
                  <tr key={a.id} className="hover:bg-accent/5">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        {a.image_url ? (
                          <img src={a.image_url} alt="" className="w-10 h-10 rounded-lg object-cover bg-muted shrink-0" />
                        ) : (
                          <div className="w-10 h-10 rounded-lg bg-muted grid place-items-center text-muted-foreground text-xs shrink-0">{t.admin.fields.noImage}</div>
                        )}
                        <div className="min-w-0">
                          <span className="font-medium line-clamp-1 block">{a.title} <TestBadge show={a.is_test} /></span>
                          {status === "open" && a.scheduled_start_time && (
                            <span className="text-[10px] font-semibold text-warning inline-flex items-center gap-1 mt-0.5"><Clock className="w-3 h-3" />{t.auction.scheduledBadge}: {new Date(a.scheduled_start_time).toLocaleString("en-GB")}</span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="iconSm"
                          onClick={() => toggleFeatured(a)}
                          aria-pressed={!!a.featured}
                          aria-label={a.featured ? t.admin.featuredOn : t.admin.featuredOff}
                          title={a.featured ? t.admin.featuredOn : t.admin.featuredOff}
                          className={cn(
                            "h-9 w-9",
                            a.featured
                              ? "bg-primary/10 border-primary/40 text-primary shadow-[0_0_14px_-7px_hsl(var(--primary)/0.8)]"
                              : "bg-background border-border text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <Star className={cn("w-4 h-4", a.featured && "fill-current")} />
                        </Button>
                        {positionOf(a) > 0 && (
                          <div className="flex flex-col">
                            <button
                              type="button"
                              disabled={positionOf(a) <= 1}
                              onClick={() => setFeaturedPosition(a, positionOf(a) - 1)}
                              title={t.admin.moveUp || "Move up"}
                              aria-label={t.admin.moveUp || "Move up"}
                              className="h-4 w-6 grid place-items-center rounded text-muted-foreground hover:text-foreground hover:bg-secondary disabled:opacity-30 disabled:pointer-events-none"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={positionOf(a) >= featuredList.length}
                              onClick={() => setFeaturedPosition(a, positionOf(a) + 1)}
                              title={t.admin.moveDown || "Move down"}
                              aria-label={t.admin.moveDown || "Move down"}
                              className="h-4 w-6 grid place-items-center rounded text-muted-foreground hover:text-foreground hover:bg-secondary disabled:opacity-30 disabled:pointer-events-none"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                        {positionOf(a) > 0 && (
                          <select
                            value={positionOf(a)}
                            onChange={(e) => setFeaturedPosition(a, e.target.value)}
                            title={t.admin.featuredPosition || "Highlight position"}
                            aria-label={t.admin.featuredPosition || "Highlight position"}
                            className="h-7 rounded-md border border-primary/40 bg-primary/10 px-1 text-[11px] font-semibold text-primary tabular-nums outline-none focus:ring-2 focus:ring-primary/30"
                          >
                            {featuredList.map((_, i) => (
                              <option key={i} value={i + 1}>#{i + 1}</option>
                            ))}
                          </select>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {/* Only the moves the lifecycle allows from the stored status;
                          picking one runs its server action. */}
                      <SelectField
                        value={moves.includes(status) ? status : a.status}
                        onChange={(e) => transition(a, e.target.value)}
                        disabled={changingId === a.id || moves.length < 2}
                        className="text-xs"
                        triggerClassName={cn("w-auto font-semibold", statusStyles[status])}
                      >
                        {moves.map((s) => (
                          <option key={s} value={s}>{moveLabel(a, s)}</option>
                        ))}
                      </SelectField>
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell">{formatMoney(Number(a.cost_price || 0))}</td>
                    {/* Closest to Price sells at the admin-set price; highest bid at the top bid. */}
                    <td className="px-4 py-3 font-semibold">{formatMoney(Number((a.mode === "closest" ? a.target_price : a.current_price) || 0))}</td>
                    <td className="px-4 py-3 hidden sm:table-cell text-muted-foreground">{filled}/{a.max_subscribers}</td>
                    <td className="px-4 py-3 hidden md:table-cell text-muted-foreground">
                      {a.mode === "closest" ? (
                        <span className="inline-flex items-center rounded-full bg-primary/10 text-primary px-2 py-0.5 text-xs font-semibold">{a.bids_per_participant ?? 5}</span>
                      ) : "—"}
                    </td>
                    <td className="px-4 py-3 hidden md:table-cell text-muted-foreground">{formatDuration(a.duration_minutes, t)}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        {a.status === "open" && (
                          <Button variant="outline" size="sm" className="border-accent/35 text-accent" onClick={() => transition(a, "live")} disabled={changingId === a.id}>
                            <Play className="w-4 h-4" />{t.auction.statusLive}
                          </Button>
                        )}
                        {a.status === "live" && (
                          <Button variant="destructive" size="sm" onClick={() => transition(a, "ended")} disabled={changingId === a.id}>
                            <Square className="w-4 h-4" />{t.admin.live?.endNow || t.auction.statusEnded}
                          </Button>
                        )}
                        {(a.status === "open" || a.status === "live") && (
                          <Button variant="outline" size="sm" className="border-destructive/40 text-destructive hover:bg-destructive/10" onClick={() => cancelOne(a)} disabled={changingId === a.id} title={L.cancel}>
                            <Ban className="w-4 h-4" /><span className="hidden lg:inline">{L.cancel}</span>
                          </Button>
                        )}
                        {/* Ended / cancelled rows: Relaunch and Archive replace End now. */}
                        {(a.status === "ended" || a.status === "voided") && (
                          <>
                            <Button variant="outline" size="sm" className="border-accent/35 text-accent" onClick={() => transition(a, "open")} disabled={changingId === a.id}>
                              <RotateCcw className="w-4 h-4" />{L.relaunch}
                            </Button>
                            <Button variant="outline" size="sm" onClick={() => transition(a, "archived")} disabled={changingId === a.id}>
                              <Archive className="w-4 h-4" />{L.archive}
                            </Button>
                          </>
                        )}
                        <Button variant="ghost" size="icon" onClick={() => openEdit(a)} aria-label={t.admin.edit || "Edit"}><Pencil className="w-4 h-4" /></Button>
                        {/* Only never-run auctions can be deleted; the rest are archived. */}
                        {canDelete(a) && (
                          <Button variant="ghost" size="icon" onClick={() => handleDelete(a)} className="text-destructive hover:text-destructive"><Trash2 className="w-4 h-4" /></Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {view === "all" ? (
          <AdminPagination {...allPage.pagination} leading={featuredBadge} />
        ) : (
          <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-t border-border">
            {featuredBadge}
            <p className="text-xs text-muted-foreground tabular-nums">{rows.length} {rows.length === 1 ? "item" : "items"}</p>
          </div>
        )}
      </div>
      )}

      <AuctionFormDialog auction={editing} open={dialogOpen} onOpenChange={setDialogOpen} onSaved={load} />
    </div>
  );
}

const PAGE_SIZE = 10;
const ENDED_STATUSES = ["ended"];
const ARCHIVED_STATUSES = ["archived"];

/** Full data view for ended auctions: search, filters, pagination, export, details and revenue. */
/** onTransition(a, to) runs Relaunch / Archive; null = read-only (the Archived tab). */
function EndedAuctions({ statuses, users: knownUsers, t, onEdit, onTransition, busyId, onReload }) {
  const currency = t?.common?.currency || "$";
  const money = (n) => formatMoney(Number(n || 0));
  const date = (v) => (v ? new Date(v).toLocaleString("en-GB") : "—");

  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [payment, setPayment] = useState("all");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [intervalSec, setIntervalSec] = useState(30);

  const qcEnded = useQueryClient();
  const refresh = useCallback(() => {
    setRefreshing(true);
    qcEnded.invalidateQueries({ queryKey: adminKeys.auctionBids() });
    qcEnded.invalidateQueries({ queryKey: adminKeys.auctionsEnded() });
    setRefreshKey((k) => k + 1);
    onReload?.();
    setLastRefresh(new Date());
    setTimeout(() => setRefreshing(false), 500);
  }, [onReload, qcEnded]);

  useEffect(() => {
    if (!autoRefresh) return;
    // Skipped while the tab is hidden; the reload goes through the shared query.
    const id = setInterval(() => { if (!document.hidden) refresh(); }, Math.max(5, intervalSec) * 1000);
    return () => clearInterval(id);
  }, [autoRefresh, intervalSec, refresh]);

  const labels = {
    search: t?.admin?.results?.searchPlaceholder || "Search by ID, title or winner",
    from: t?.admin?.results?.from || "From",
    to: t?.admin?.results?.to || "To",
    all: t?.admin?.stats?.total || "All",
    paid: t?.admin?.results?.paid || "Paid",
    unpaid: t?.admin?.results?.unpaid || "Unpaid",
    exportCsv: t?.admin?.results?.exportCsv || "Export CSV",
    print: t?.admin?.results?.print || "Print / PDF",
    reset: t?.admin?.results?.reset || "Reset",
    revenue: t?.admin?.revenue || "Revenue",
    entryFees: t?.admin?.results?.entryFees || "Entry fees",
    bidFees: t?.admin?.results?.bidFees || "Bid fees",
    seats: t?.admin?.subs || "Seats",
    totals: t?.admin?.results?.totals || "Total",
    page: t?.admin?.results?.page || "Page",
    results: t?.admin?.results?.count || "results",
  };

  // One server page (admin_ended_auctions): search, filters, paging, bid counts
  // and the revenue totals for every match all come from Postgres.
  const search = useDebouncedValue(q.trim());
  const filters = { statuses, search, from, to, payment };
  useEffect(() => { setPage(1); }, [JSON.stringify(filters)]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: result } = useQuery(endedAuctionsQuery({ ...filters, page, pageSize: PAGE_SIZE }));
  const pageItems = result?.rows ?? NO_AUCTIONS;
  const totalCount = result?.total ?? 0;
  const pageCount = result?.pageCount ?? 1;
  const safePage = Math.min(page, pageCount);
  const totals = result?.totals ?? NO_TOTALS;
  const maxTotal = Math.max(totals.maxTotal || 0, 1);
  const filtered = { length: totalCount }; // match count, for the existing labels below

  // Winner names for just this page, on top of the shared lookup.
  const pageUsers = useAdminUsersByIds(pageItems.flatMap((a) => [a.winner_id, a.highest_bidder_id]));
  const users = useMemo(() => ({ ...knownUsers, ...pageUsers }), [knownUsers, pageUsers]);
  const winnerNameOf = (a) => {
    const w = users[a.winner_id] || users[a.highest_bidder_id];
    return a.winner_name || (w ? w.full_name || w.email : "");
  };

  const revenueOf = (a) => {
    const seats = a.subscriber_ids?.length || 0;
    const entry = seats * Number(a.entry_fee || 0);
    const bidRev = a.mode === "closest" ? Number(a.bid_count || 0) * Number(a.bid_fee || 0) : 0;
    return { seats, entry, bidRev, total: entry + bidRev };
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      const lines = [
        ["auction_id", "title", "mode", "status", "start_time", "end_time", "duration_minutes", "seats", "min_participants", "entry_fee", "bid_fee", "start_price", "current_price", "target_price", "round", "winner", "paid", "entry_revenue", "bid_fee_revenue", "total_revenue"].join(","),
      ];
      const bidLines = [["auction_id", "auction_title", "round", "archived", "burned", "bidder", "amount", "created_date"].join(",")];
      const all = [];
      for (let p = 1; ; p++) {
        const res = await fetchEndedAuctions({ ...filters, page: p, pageSize: 500 });
        all.push(...res.rows);
        if (p >= res.pageCount) break;
      }
      for (const a of all) {
        const r = revenueOf(a);
        lines.push([a.id, a.title, a.mode, a.status, a.start_time, a.end_time, a.duration_minutes, r.seats, a.min_participants ?? "", a.entry_fee, a.bid_fee, a.start_price, a.current_price, a.target_price ?? "", a.round ?? 1, winnerNameOf(a), a.paid ? "yes" : "no", r.entry.toFixed(2), r.bidRev.toFixed(2), r.total.toFixed(2)].map(esc).join(","));
        const bids = await base44.entities.Bid.filter({ auction_id: a.id }, "-created_date", 500).catch(() => []);
        (bids || []).forEach((b) => {
          const u = users[b.user_id];
          bidLines.push([a.id, a.title, b.round ?? 1, b.archived ? "yes" : "no", b.burned ? "yes" : "no", u ? u.full_name || u.email : b.user_id, b.amount, b.created_date].map(esc).join(","));
        });
      }
      const csv = `ENDED AUCTIONS\n${lines.join("\n")}\n\nBID HISTORY\n${bidLines.join("\n")}\n`;
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `ended-auctions-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success(labels.exportCsv);
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="native-panel rounded-2xl p-4 space-y-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={labels.search}
              className="w-full h-9 rounded-xl border border-border bg-background pl-9 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </div>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {labels.from}
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 rounded-xl border border-border bg-background px-2 text-sm text-foreground" />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {labels.to}
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 rounded-xl border border-border bg-background px-2 text-sm text-foreground" />
          </label>
          <SelectField value={payment} onChange={(e) => setPayment(e.target.value)} className="h-9 rounded-xl border border-border bg-background px-2 text-sm">
            <option value="all">{labels.all}</option>
            <option value="paid">{labels.paid}</option>
            <option value="unpaid">{labels.unpaid}</option>
          </SelectField>
          <Button variant="outline" size="sm" onClick={() => { setQ(""); setFrom(""); setTo(""); setPayment("all"); }}>{labels.reset}</Button>
          <Button size="sm" className="gap-2" onClick={exportCsv} disabled={exporting || !filtered.length}>
            <Download className="w-4 h-4" />{labels.exportCsv}
          </Button>
          <Button variant="outline" size="sm" className="gap-2" onClick={() => window.print()} disabled={!filtered.length}>
            <FileText className="w-4 h-4" />{labels.print}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" className="gap-2" onClick={refresh} disabled={refreshing}>
            <RefreshCw className={cn("w-4 h-4", refreshing && "animate-spin")} />
            {t?.common?.refresh || "Refresh"}
          </Button>
          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} className="accent-primary w-4 h-4" />
            {t?.admin?.results?.autoRefresh || "Auto-refresh"}
          </label>
          <SelectField
            value={intervalSec}
            onChange={(e) => setIntervalSec(Number(e.target.value))}
            disabled={!autoRefresh}
            className="h-8 rounded-xl border border-border bg-background px-2 text-xs disabled:opacity-50"
          >
            <option value={15}>15s</option>
            <option value={30}>30s</option>
            <option value={60}>60s</option>
            <option value={300}>5m</option>
          </SelectField>
          {lastRefresh && (
            <span className="text-[11px] text-muted-foreground">
              {(t?.admin?.results?.lastUpdated || "Updated")}: {lastRefresh.toLocaleTimeString("en-GB")}
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{filtered.length} {labels.results}</p>
      </div>

      {filtered.length > 0 && (
        <div className="native-panel rounded-2xl p-5 space-y-4">
          <h3 className="font-heading text-sm font-bold inline-flex items-center gap-2"><BarChart3 className="w-4 h-4 text-primary" />{labels.revenue}</h3>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Cell label={labels.entryFees} value={money(totals.entry)} />
            <Cell label={labels.bidFees} value={money(totals.bidRev)} />
            <Cell icon={Users} label={labels.seats} value={totals.seats} />
            <Cell label={labels.totals} value={money(totals.total)} />
          </div>
          <div className="space-y-2">
            {pageItems.map((a) => {
              const r = revenueOf(a);
              return (
                <div key={a.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="truncate text-muted-foreground">{a.title} <TestBadge show={a.is_test} /></span>
                    <span className="shrink-0 font-semibold">{money(r.total)}</span>
                  </div>
                  <div className="h-2 rounded-full bg-secondary overflow-hidden flex">
                    <div className="bg-primary h-full" style={{ width: `${(r.entry / maxTotal) * 100}%` }} title={`${labels.entryFees}: ${money(r.entry)}`} />
                    <div className="bg-warning h-full" style={{ width: `${(r.bidRev / maxTotal) * 100}%` }} title={`${labels.bidFees}: ${money(r.bidRev)}`} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-primary" />{labels.entryFees}</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-warning" />{labels.bidFees}</span>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border p-12 text-center text-muted-foreground">{t.admin.results?.empty || t.home.empty}</div>
      ) : pageItems.map((a) => {
        const seats = a.subscriber_ids?.length || 0;
        const winnerName = winnerNameOf(a) || (t.admin.results?.noWinner || "—");
        const closest = a.mode === "closest";
        const totalNumbers = closest ? Math.max(Math.round(Number(a.target_price || 0) * 100), 0) : 0;
        const r = revenueOf(a);
        const expanded = openId === a.id;
        return (
          <div key={a.id} className="native-panel rounded-2xl overflow-hidden">
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <button type="button" onClick={() => setOpenId(expanded ? null : a.id)} className="flex items-center gap-3 min-w-0 text-start flex-1">
                  {a.image_url ? (
                    <img src={a.image_url} alt="" className="w-12 h-12 rounded-xl object-cover bg-muted shrink-0" />
                  ) : (
                    <div className="w-12 h-12 rounded-xl bg-muted shrink-0" />
                  )}
                  <div className="min-w-0">
                    <h3 className="font-heading text-lg font-semibold truncate">{a.title} <TestBadge show={a.is_test} /></h3>
                    <p className="text-xs text-muted-foreground truncate">
                      {closest ? (t.admin.fields?.modeClosest || "Closest price") : (t.admin.fields?.modeAscending || "Ascending")}
                      {" · "}{t.admin.results?.endedAt || "Ended"}: {date(a.end_time)}
                      {" · "}#{String(a.id).slice(0, 8)}
                    </p>
                  </div>
                  <ChevronDown className={cn("w-4 h-4 text-muted-foreground shrink-0 transition-transform", expanded && "rotate-180")} />
                </button>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={cn("text-xs font-semibold px-2.5 py-1 rounded-full", a.paid ? "bg-success/15 text-success" : "bg-warning/15 text-warning")}>
                    {a.paid ? labels.paid : labels.unpaid}
                  </span>
                  {a.winner_notified && (
                    <span className="inline-flex items-center gap-1 text-xs text-success"><CheckCircle2 className="w-3.5 h-3.5" />{t.admin.results?.notified || "Notified"}</span>
                  )}
                  <Button variant="ghost" size="icon" onClick={() => onEdit(a)}><Pencil className="w-4 h-4" /></Button>
                  {onTransition && (
                    <>
                      <Button variant="outline" size="sm" className="border-accent/35 text-accent" onClick={() => onTransition(a, "open")} disabled={busyId === a.id}>
                        <RotateCcw className="w-4 h-4" />{t.admin.lifecycle.relaunch}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => onTransition(a, "archived")} disabled={busyId === a.id}>
                        <Archive className="w-4 h-4" />{t.admin.lifecycle.archive}
                      </Button>
                    </>
                  )}
                </div>
              </div>

              {expanded && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <Cell icon={Trophy} label={t.admin.results?.winner || "Winner"} value={winnerName} />
                  <Cell label={t.admin.results?.winningBid || "Winning price"} value={money(a.current_price)} />
                  <Cell icon={Users} label={t.admin.subs} value={`${seats}/${a.min_participants ?? a.max_subscribers}`} />
                  <Cell label={t.admin.revenue?.productCost || "Product cost"} value={money(a.cost_price)} />
                  <Cell label={t.auction.duration} value={formatDuration(a.duration_minutes, t)} />
                  <Cell label={labels.entryFees} value={money(r.entry)} />
                  <Cell label={labels.bidFees} value={money(r.bidRev)} />
                  <Cell label={labels.totals} value={money(r.total)} />
                  <Cell label={t.admin.fields?.entryFee || "Entry fee"} value={money(a.entry_fee)} />
                  {closest && <Cell label={t.admin.fields?.targetPrice || "Target price"} value={money(a.target_price)} />}
                  {closest && <Cell icon={Flame} label={t.admin.numbers?.total || "Total numbers"} value={totalNumbers} />}
                  {closest && <Cell label={t.admin.fields?.onFreeNumbers || "Free numbers"} value={a.bids_per_participant ?? 5} />}
                  {closest && <Cell label={t.admin.fields?.onMaxExtra || "Max extra numbers"} value={Number(a.extra_bid_price || 0) > 0 ? `${a.max_extra_numbers ?? 0} × ${money(a.extra_bid_price)}` : "—"} />}
                  <Cell label={t.admin.fields?.rounds || "Round"} value={a.round ?? 1} />
                  <Cell label={t.auction.statusLive} value={date(a.start_time)} />
                  <Cell label="ID" value={a.id} />
                </div>
              )}
            </div>
            {expanded && <AuctionBidsLog auction={a} users={users} defaultOpen refreshKey={refreshKey} />}
          </div>
        );
      })}

      {pageCount > 1 && (
        <div className="flex items-center justify-between gap-3 print:hidden">
          <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={safePage === 1}>
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="text-xs text-muted-foreground">{labels.page} {safePage} / {pageCount}</span>
          <Button variant="outline" size="sm" onClick={() => setPage((p) => Math.min(pageCount, p + 1))} disabled={safePage === pageCount}>
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>
      )}
    </div>
  );
}

function Cell({ icon: Icon, label, value }) {
  return (
    <div className="rounded-xl border border-accent/15 bg-background/60 px-3 py-2">
      <p className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
        {Icon && <Icon className="w-3 h-3" />}{label}
      </p>
      <p className="text-sm font-semibold truncate" title={String(value)}>{value}</p>
    </div>
  );
}