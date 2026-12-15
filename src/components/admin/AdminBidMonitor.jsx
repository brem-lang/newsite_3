import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivitySquare, AlertTriangle, CheckCircle2, Gauge, RefreshCw, ShieldAlert } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAdminPage, useAdminUsersByIds, useAdminAuctionsByIds, adminPageQuery, adminSection, adminRpc, firstPage, warmAdmin, warmLabels, isLabelLoading } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { useInvalidateOn } from "@/lib/queries/live";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CURRENCY_SYMBOL, formatMoney } from "@/lib/currency";
import AdminPagination from "@/components/admin/AdminPagination";
import LabelPlaceholder from "@/components/admin/LabelPlaceholder";

const FILTERS = ["all", "error", "warning", "info"];

/**
 * Bid observability: every bid/join/settlement attempt with its outcome,
 * latency and detected anomalies, so rare inconsistencies are debuggable.
 */
const NO_STATS = { total: 0, accepted: 0, errors: 0, anomalies: 0, p95: 0, rate: 0 };
const filtersFor = (filter) => ({ sort: "-created_date", where: filter === "all" ? {} : { severity: filter } });

/** Last-hour health numbers, counted in Postgres (admin_bid_monitor_stats). */
const statsQuery = (live) =>
  adminSection(
    adminKeys.bidMonitorStats(),
    async () => ({ ...NO_STATS, ...((await adminRpc("admin_bid_monitor_stats", { _since: new Date(Date.now() - 3_600_000).toISOString() })) || {}) }),
    { refetchInterval: live ? 30_000 : false, refetchIntervalInBackground: false },
  );

/** Route loader: the health numbers, the first page of events and its names. */
export const prefetch = async (qc) => {
  const params = firstPage(filtersFor("all"));
  const [, first] = await warmAdmin(qc, statsQuery(true), adminPageQuery("BidEvent", adminKeys.bidMonitorPage(params), params));
  await warmLabels(qc, first?.rows, { users: ["user_id"], auctions: ["auction_id"] });
};

export default function AdminBidMonitor() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [filter, setFilter] = useState("all");
  const [live, setLive] = useState(true);

  // One server page of the event log; in live mode a 30s safety poll (paused
  // in background tabs) backs up the realtime stream below.
  const table = useAdminPage("BidEvent", adminKeys.bidMonitorPage, filtersFor(filter), {
    refetchInterval: live ? 30_000 : false,
    refetchIntervalInBackground: false,
  });
  const { rows: visible, isFetching: loading, page, queryKey } = table;
  const total = table.total;
  const { data: stats = NO_STATS } = useQuery(statsQuery(live));
  const load = useCallback(() => qc.invalidateQueries({ queryKey: adminKeys.bidMonitorAll() }), [qc]);

  // Labels for just the rows on this page.
  const users = useAdminUsersByIds(visible.map((e) => e.user_id));
  const auctions = useAdminAuctionsByIds(visible.map((e) => e.auction_id));

  // New events go straight onto page 1 (when they match the filter); other
  // pages and the stats refresh on the throttled invalidation below.
  useEffect(() => {
    if (!live || page !== 1) return;
    return base44.entities.BidEvent.subscribe(({ data, event }) => {
      if (!data?.id || event === "DELETE") return;
      if (filter !== "all" && data.severity !== filter) return;
      qc.setQueryData(queryKey, (prev) => {
        if (!prev) return prev;
        const known = prev.rows.some((e) => e.id === data.id);
        const rows = [data, ...prev.rows.filter((e) => e.id !== data.id)].slice(0, prev.pageSize);
        const total = known ? prev.total : prev.total + 1;
        return { ...prev, rows, total, pageCount: Math.max(1, Math.ceil(total / prev.pageSize)) };
      });
    }, { onReconnect: () => qc.invalidateQueries({ queryKey }) });
  }, [live, page, filter, qc, JSON.stringify(queryKey)]); // eslint-disable-line react-hooks/exhaustive-deps
  useInvalidateOn(base44.entities.BidEvent, adminKeys.bidMonitorStats(), { throttleMs: 5000, enabled: live });

  const who = (id) => {
    const u = users[id];
    if (!id) return "—";
    if (isLabelLoading(users, id)) return <LabelPlaceholder />;
    return u ? u.full_name || u.email || `…${String(id).slice(-6)}` : `…${String(id).slice(-6)}`;
  };

  const auctionLabel = (id) =>
    auctions[id]?.title || (isLabelLoading(auctions, id) ? <LabelPlaceholder /> : id ? `…${String(id).slice(-6)}` : "—");

  // Right rail: the selected row in full, and a summary of this page.
  const [selectedId, setSelectedId] = useState(null);
  const selected = visible.find((e) => e.id === selectedId) || null;
  const summary = useMemo(() => summarize(visible), [visible]);

  return (
    <div className="admin-fit-xl flex flex-col gap-4">
      {/* Last hour, counted on the server. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3 shrink-0">
        <Stat icon={ActivitySquare} label="Events (1h)" value={stats.total} />
        <Stat icon={CheckCircle2} label="Accepted" value={stats.accepted} tone="emerald" />
        <Stat icon={AlertTriangle} label="Errors" value={stats.errors} sub={`${stats.rate}% error rate`} tone={stats.errors ? "rose" : "muted"} />
        <Stat icon={ShieldAlert} label="Anomalies" value={stats.anomalies} sub={stats.anomalies ? "Price regression or unpaid settlement" : "None detected"} tone={stats.anomalies ? "rose" : "muted"} />
        <Stat icon={Gauge} label="p95 latency" value={`${stats.p95} ms`} />
      </div>

      <div className="flex-1 min-h-0 flex flex-col xl:flex-row gap-4">
        {/* Event log: fills what is left and scrolls inside. */}
        <div className="admin-table-card flex-1 min-w-0 min-h-[24rem] xl:min-h-0 flex flex-col rounded-2xl border border-border bg-card overflow-hidden">
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-border">
            <div className="inline-flex rounded-lg border border-border p-0.5 bg-secondary/40">
              {FILTERS.map((f) => (
                <button
                  key={f}
                  onClick={() => { setFilter(f); setSelectedId(null); }}
                  className={cn(
                    "px-3 py-1 rounded-md text-xs font-semibold capitalize transition-colors",
                    filter === f ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {f}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground tabular-nums">{total} event{total === 1 ? "" : "s"}</p>
          </div>

          <div className="admin-table-scroll">
            <table className="w-full text-sm">
              <thead className="bg-secondary/60 text-muted-foreground">
                <tr className="text-start">
                  <Th>Time</Th><Th>Event</Th><Th>Auction</Th><Th>User</Th>
                  <Th>Amount</Th><Th>Price</Th><Th>Outcome</Th><Th>Latency</Th>
                </tr>
              </thead>
              <tbody>
                {total === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-muted-foreground">
                      {loading ? "Loading…" : "No bid events recorded yet."}
                    </td>
                  </tr>
                ) : (
                  visible.map((e) => (
                    <tr
                      key={e.id}
                      onClick={() => setSelectedId(e.id === selectedId ? null : e.id)}
                      className={cn(
                        "border-b border-border/60 cursor-pointer transition-colors",
                        e.id === selectedId ? "bg-accent/10" : e.details?.anomaly ? "bg-destructive/10 hover:bg-destructive/15" : e.severity === "error" ? "bg-destructive/5 hover:bg-destructive/10" : "hover:bg-secondary/40",
                      )}
                    >
                      <Td className="whitespace-nowrap text-muted-foreground tabular-nums">
                        <span className={cn("inline-block w-1.5 h-1.5 rounded-full me-2 align-middle", SEV_DOT[e.severity] || SEV_DOT.info)} />
                        {new Date(e.created_date).toLocaleTimeString("en-GB")}
                      </Td>
                      <Td className="font-semibold capitalize">{e.event}</Td>
                      <Td className="max-w-[220px] truncate">{auctionLabel(e.auction_id)}</Td>
                      <Td className="max-w-[160px] truncate">{who(e.user_id)}</Td>
                      <Td className="font-mono tabular-nums">{e.amount != null ? formatMoney(Number(e.amount)) : "—"}</Td>
                      <Td className="font-mono tabular-nums text-muted-foreground whitespace-nowrap">
                        {formatMoney(Number(e.price_before || 0))} → {formatMoney(Number(e.price_after || 0))}
                      </Td>
                      <Td className="whitespace-nowrap">
                        <OutcomeBadge e={e} />
                        {e.details?.anomaly && <span className="ms-2 text-[11px] font-bold text-destructive">{e.details.anomaly}</span>}
                        {e.details?.burned && <span className="ms-2 text-[11px] font-bold text-warning">burned</span>}
                      </Td>
                      <Td className={cn("font-mono tabular-nums", e.latency_ms >= 1000 ? "text-destructive" : e.latency_ms >= 500 ? "text-warning" : "text-muted-foreground")}>
                        {e.latency_ms != null ? `${e.latency_ms} ms` : "—"}
                      </Td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <AdminPagination {...table.pagination} />
        </div>

        {/* Insight rail. */}
        <aside className="xl:w-[340px] shrink-0 min-h-0 grid gap-4 sm:grid-cols-2 xl:flex xl:flex-col xl:overflow-y-auto xl:overscroll-contain">
          <Card
            title="Event details"
            action={
              <div className="flex items-center gap-1.5">
                <Button variant={live ? "default" : "outline"} size="sm" className="h-7 gap-1.5 px-2.5 text-xs" onClick={() => setLive((v) => !v)}>
                  <span className={cn("w-1.5 h-1.5 rounded-full bg-current", live && "animate-pulse")} />
                  {live ? "Live" : "Paused"}
                </Button>
                <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" onClick={load} disabled={loading}>
                  <RefreshCw className={cn("w-3.5 h-3.5", loading && "animate-spin")} />
                  Refresh
                </Button>
              </div>
            }
          >
            {selected ? (
              <EventDetail e={selected} auction={auctionLabel(selected.auction_id)} user={who(selected.user_id)} onClose={() => setSelectedId(null)} />
            ) : (
              <p className="text-sm text-muted-foreground">Click a row to see everything recorded for that event.</p>
            )}
          </Card>

          <Card title="Outcomes" note="this page">
            <OutcomeBar counts={summary.severity} />
            <div className="grid grid-cols-3 gap-2 text-center text-xs mt-3">
              <Legend dot={SEV_DOT.info} label="OK" value={summary.severity.info} />
              <Legend dot={SEV_DOT.warning} label="Warning" value={summary.severity.warning} />
              <Legend dot={SEV_DOT.error} label="Error" value={summary.severity.error} />
            </div>
          </Card>

          <Card title="Latency" note="this page">
            <div className="space-y-2">
              {summary.latency.map((b) => (
                <BarRow key={b.label} label={b.label} value={b.count} max={summary.latencyMax} tone={b.tone} />
              ))}
            </div>
          </Card>

          <Card title="By event" note="this page">
            <div className="space-y-2">
              {summary.events.map(([k, n]) => <BarRow key={k} label={k} value={n} max={summary.eventsMax} capitalize />)}
              {summary.events.length === 0 && <p className="text-sm text-muted-foreground">No events.</p>}
            </div>
          </Card>

          <Card title="Rejections & errors" note="this page">
            {summary.reasons.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing rejected.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {summary.reasons.map(([reason, n]) => (
                  <li key={reason} className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs truncate">{reason}</span>
                    <span className="tabular-nums font-semibold">{n}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}

const SEV_DOT = { info: "bg-success", warning: "bg-warning", error: "bg-destructive" };

/** Counts for the insight rail, from the rows on screen. */
function summarize(rows) {
  const severity = { info: 0, warning: 0, error: 0 };
  const events = {};
  const reasons = {};
  const buckets = [
    { label: "< 200 ms", max: 200, count: 0 },
    { label: "200–499 ms", max: 500, count: 0 },
    { label: "500–999 ms", max: 1000, count: 0, tone: "warning" },
    { label: "≥ 1 s", max: Infinity, count: 0, tone: "rose" },
  ];
  rows.forEach((e) => {
    severity[e.severity in severity ? e.severity : "info"] += 1;
    events[e.event || "other"] = (events[e.event || "other"] || 0) + 1;
    if (e.reason && e.severity !== "info") reasons[e.reason] = (reasons[e.reason] || 0) + 1;
    if (e.latency_ms != null) buckets.find((b) => e.latency_ms < b.max).count += 1;
  });
  const ev = Object.entries(events).sort((a, b) => b[1] - a[1]);
  return {
    severity,
    events: ev,
    eventsMax: Math.max(1, ...ev.map(([, n]) => n)),
    reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]),
    latency: buckets,
    latencyMax: Math.max(1, ...buckets.map((b) => b.count)),
  };
}

function OutcomeBadge({ e }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold",
        e.severity === "error" ? "bg-destructive text-destructive-foreground" : e.severity === "warning" ? "bg-warning/15 text-warning" : "bg-success/15 text-success",
      )}
    >
      {e.reason || e.outcome}
    </span>
  );
}

function EventDetail({ e, auction, user, onClose }) {
  const extra = Object.entries(e.details || {});
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold capitalize">{e.event}</p>
          <p className="text-xs text-muted-foreground">{new Date(e.created_date).toLocaleString("en-GB")}</p>
        </div>
        <OutcomeBadge e={e} />
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground">Auction</dt><dd className="truncate font-medium">{auction}</dd>
        <dt className="text-muted-foreground">User</dt><dd className="truncate font-medium">{user}</dd>
        <dt className="text-muted-foreground">Amount</dt><dd className="font-mono">{e.amount != null ? formatMoney(Number(e.amount)) : "—"}</dd>
        <dt className="text-muted-foreground">Price</dt><dd className="font-mono">{formatMoney(Number(e.price_before || 0))} → {formatMoney(Number(e.price_after || 0))}</dd>
        <dt className="text-muted-foreground">Outcome</dt><dd>{e.outcome || "—"}</dd>
        <dt className="text-muted-foreground">Reason</dt><dd className="font-mono">{e.reason || "—"}</dd>
        <dt className="text-muted-foreground">Latency</dt><dd className="font-mono">{e.latency_ms != null ? `${e.latency_ms} ms` : "—"}</dd>
        {extra.map(([k, v]) => (
          <React.Fragment key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-mono break-all">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
          </React.Fragment>
        ))}
        <dt className="text-muted-foreground">ID</dt><dd className="font-mono text-muted-foreground truncate">{e.id}</dd>
      </dl>
      <Button variant="ghost" size="sm" className="w-full" onClick={onClose}>Clear selection</Button>
    </div>
  );
}

function Card({ title, note, action, children }) {
  return (
    <section className="rounded-2xl border border-border bg-card p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{title}</p>
        {note && <span className="text-[11px] font-medium text-muted-foreground">{note}</span>}
        {action}
      </div>
      {children}
    </section>
  );
}

function OutcomeBar({ counts }) {
  const total = counts.info + counts.warning + counts.error;
  if (!total) return <div className="h-2.5 rounded-full bg-secondary" />;
  return (
    <div className="h-2.5 rounded-full bg-secondary overflow-hidden flex">
      {["info", "warning", "error"].map((k) => counts[k] > 0 && (
        <div key={k} className={SEV_DOT[k]} style={{ width: `${(counts[k] / total) * 100}%` }} />
      ))}
    </div>
  );
}

function Legend({ dot, label, value }) {
  return (
    <div>
      <p className="font-bold text-base tabular-nums">{value}</p>
      <p className="text-muted-foreground inline-flex items-center gap-1"><span className={cn("w-1.5 h-1.5 rounded-full", dot)} />{label}</p>
    </div>
  );
}

function BarRow({ label, value, max, tone, capitalize }) {
  const color = tone === "rose" ? "bg-destructive" : tone === "warning" ? "bg-warning" : "bg-info";
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)_2rem] items-center gap-2 text-xs">
      <span className={cn("text-muted-foreground truncate", capitalize && "capitalize")}>{label}</span>
      <div className="h-2 rounded-full bg-secondary overflow-hidden">
        <div className={cn("h-full rounded-full", color)} style={{ width: `${(value / max) * 100}%` }} />
      </div>
      <span className="tabular-nums text-end font-semibold">{value}</span>
    </div>
  );
}

function Stat({ icon: Icon, label, value, sub, tone = "blue" }) {
  const tones = {
    blue: "text-info",
    emerald: "text-success",
    rose: "text-destructive",
    muted: "text-muted-foreground",
  };
  return (
    <div className={cn("rounded-2xl border bg-card px-4 py-3", tone === "rose" ? "border-destructive/30" : "border-border")}>
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        <Icon className={cn("w-3.5 h-3.5", tones[tone])} />
        {label}
      </div>
      <p className={cn("mt-1 text-xl font-bold tracking-tight tabular-nums", tone === "rose" && "text-destructive")}>{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground truncate">{sub}</p>}
    </div>
  );
}

const Th = ({ children }) => <th className="px-4 py-2.5 text-start font-semibold whitespace-nowrap">{children}</th>;
const Td = ({ children, className }) => <td className={cn("px-4 py-2.5", className)}>{children}</td>;
