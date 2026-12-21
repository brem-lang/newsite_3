import React, { useEffect, useState, useCallback, useMemo } from "react";
import { Users, Gavel, Trophy, Flame, Coins, Radio, AlertTriangle } from "lucide-react";
import { cancelAuction, cancelConfirm, endedMessage } from "@/lib/auctionLifecycle";
import { base44 } from "@/api/base44Client";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAdminUserMap, adminLookups, warmAdmin } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import TestBadge from "@/components/admin/TestBadge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatCountdownCompact, timeRemaining } from "@/lib/auction";
import LiveAuctionMonitor, { computeLiveStats } from "@/components/admin/LiveAuctionMonitor";

import { needsReread, throttled } from "@/lib/auctionRows";
import { formatMoney } from "@/lib/currency";
const NONE = [];

const liveListQuery = () => ({
  queryKey: adminKeys.liveAuctions(),
  queryFn: async () =>
    (await base44.entities.Auction.filter({ status: "live" }, "-created_date", 50)) || [],
  staleTime: 10_000,
});

const liveDetailQuery = (id) => ({
  queryKey: adminKeys.liveDetail(id),
  queryFn: async () => {
    const [bids, credits, txns] = await Promise.all([
      base44.entities.Bid.filter({ auction_id: id }, "-created_date", 1000).catch(() => []),
      base44.entities.BidCredit.filter({ auction_id: id }, "-created_date", 500).catch(() => []),
      base44.entities.WalletTransaction.filter({ auction_id: id }, "-created_date", 1000).catch(
        () => [],
      ),
    ]);
    return { bids: bids || [], credits: credits || [], txns: txns || [] };
  },
  staleTime: 10_000,
});

/** Route loader: the live auctions, each one's stats, and the user lookup. */
export const prefetch = async (qc) => {
  const [auctions] = await warmAdmin(qc, liveListQuery(), adminLookups.users());
  await warmAdmin(qc, ...(auctions || []).slice(0, 100).map((a) => liveDetailQuery(a.id)));
};

export default function AdminLive() {
  const { t, format } = useI18n();
  const askConfirm = useConfirm();
  const qc = useQueryClient();
  const [now, setNow] = useState(Date.now());
  const [ending, setEnding] = useState(null);
  const [openId, setOpenId] = useState(null);
  const users = useAdminUserMap();

  const currency = t?.common?.currency || "$";

  // Live auctions: cached, 20s safety poll (paused in background tabs).
  // Realtime row changes are merged straight into the cache.
  const liveKey = adminKeys.liveAuctions();
  const {
    data: auctions = NONE,
    dataUpdatedAt,
    isPending: loading,
  } = useQuery({
    ...liveListQuery(),
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  });
  const loadAuctions = useCallback(() => qc.invalidateQueries({ queryKey: liveKey }), [qc]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const reread = throttled(loadAuctions, 1000);
    const unsubscribe = base44.entities.Auction.subscribe(
      ({ data, event }) => {
        if (!data?.id) return;
        qc.setQueryData(liveKey, (prev = []) => {
          if (event === "DELETE" || (data.status && data.status !== "live"))
            return prev.filter((x) => x.id !== data.id);
          const i = prev.findIndex((x) => x.id === data.id);
          if (i === -1) {
            // A newly live auction: re-read the list (it carries every column).
            qc.invalidateQueries({ queryKey: liveKey }, { cancelRefetch: false });
            return prev;
          }
          // Live updates don't say who joined or leads: read those again.
          if (needsReread(prev[i], data)) reread.run();
          const next = [...prev];
          next[i] = { ...next[i], ...data };
          return next;
        });
      },
      { onReconnect: loadAuctions },
    );
    return () => {
      reread.cancel();
      unsubscribe();
    };
  }, [qc, loadAuctions]); // eslint-disable-line react-hooks/exhaustive-deps

  // Per-auction detail (bids, credits, wallet rows), one cached query each.
  const ids = auctions.map((x) => x.id).slice(0, 100);
  const idsKey = ids.join(",");
  const detailQueries = useQueries({
    queries: ids.map(liveDetailQuery),
  });
  const detail = {};
  ids.forEach((id, i) => {
    if (detailQueries[i]?.data) detail[id] = detailQueries[i].data;
  });
  const lastUpdate =
    Math.max(dataUpdatedAt || 0, ...detailQueries.map((q) => q.dataUpdatedAt || 0)) || Date.now();

  // Bids on the live auctions only (server-side filter). A busy auction gets
  // at most one detail re-read per 2s instead of three requests per bid.
  useEffect(() => {
    if (!idsKey) return;
    const timers = new Map();
    const refreshSoon = (id) => {
      if (timers.has(id)) return;
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          qc.invalidateQueries({ queryKey: adminKeys.liveDetail(id) }, { cancelRefetch: false });
        }, 2000),
      );
    };
    const unsub = base44.entities.Bid.subscribe(
      ({ data }) => {
        if (data?.auction_id) refreshSoon(data.auction_id);
      },
      {
        filter: `auction_id=in.(${idsKey})`,
        onReconnect: () => qc.invalidateQueries({ queryKey: adminKeys.liveDetail() }),
      },
    );
    return () => {
      unsub();
      timers.forEach(clearTimeout);
    };
  }, [idsKey, qc]);

  // Countdown clock only (no data fetching).
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const endNow = async (a) => {
    if (
      !(await askConfirm({
        title: format(t.admin.confirm.closeTitle, { title: a.title }),
        description: t.admin.confirm.closeLiveDesc,
        confirmLabel: t.admin.confirm.closeLabel,
        destructive: true,
      }))
    )
      return;
    setEnding(a.id);
    try {
      const result = await base44.functions.invoke("closeAuction", { auction_id: a.id });
      if (result?.data?.error) throw new Error(result.data.error);
      toast.success(endedMessage(t, result?.data, t.admin.live.ended));
      loadAuctions();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setEnding(null);
    }
  };

  const cancelNow = async (a) => {
    const reason = await askConfirm(cancelConfirm(t, a.title));
    if (reason === false) return;
    setEnding(a.id);
    try {
      await cancelAuction(a.id, reason);
      toast.success(t.admin.lifecycle.cancelled);
      loadAuctions();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setEnding(null);
    }
  };

  // Soonest ending first: that is the one staff watch most closely.
  const sorted = useMemo(
    () =>
      [...auctions].sort(
        (a, b) => new Date(a.end_time || 8.64e15) - new Date(b.end_time || 8.64e15),
      ),
    [auctions],
  );
  const stats = useMemo(
    () =>
      Object.fromEntries(
        sorted.map((a) => {
          const d = detail[a.id] || {};
          return [a.id, computeLiveStats(a, d.bids || NONE, d.credits || NONE, d.txns || NONE)];
        }),
      ),
    [sorted, detail], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const totals = useMemo(() => {
    const all = Object.values(stats);
    return {
      players: sorted.reduce((n, a) => n + (a.subscriber_ids?.length || 0), 0),
      bids: all.reduce((n, s) => n + s.live.length, 0),
      money: all.reduce(
        (n, s) => n + s.totals.entryTotal + s.totals.feeTotal + s.totals.creditsSpendTotal,
        0,
      ),
      belowMin: all.filter((s) => s.seated < s.seatTarget).length,
      endingSoon: sorted.filter((a) => a.end_time && timeRemaining(a, now) < 300_000)
        .length,
    };
  }, [stats, sorted, now]);

  const selected = sorted.find((a) => a.id === openId) || sorted[0] || null;
  const selectedDetail = (selected && detail[selected.id]) || {};

  return (
    <div className="admin-fit flex flex-col gap-4">
      {/* Across every live auction. */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3 shrink-0">
        <Kpi
          icon={Radio}
          label="Live auctions"
          value={sorted.length}
          sub={
            <span className="inline-flex items-center gap-1.5 font-semibold text-success" aria-live="polite">
              <span className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
              Updated {Math.max(0, Math.round((now - lastUpdate) / 1000))}s ago
            </span>
          }
        />
        <Kpi icon={Users} label="Players seated" value={totals.players} />
        <Kpi icon={Gavel} label="Bids this round" value={totals.bids} />
        <Kpi icon={Coins} label="Collected" value={formatMoney(totals.money)} />
        <Kpi
          icon={AlertTriangle}
          label="Needs attention"
          value={`${totals.endingSoon} ending · ${totals.belowMin} below min`}
          tone={totals.endingSoon || totals.belowMin ? "warning" : undefined}
          small
        />
      </div>

      {loading ? null : sorted.length === 0 ? (
        <div className="flex-1 min-h-[20rem] rounded-2xl border border-dashed border-border grid place-items-center p-10 text-center">
          <div className="space-y-3">
            <Radio className="w-8 h-8 mx-auto text-muted-foreground/50" />
            <p className="text-muted-foreground">{t.admin.live.empty}</p>
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-4">
          {/* Left: every live auction, compact and selectable. */}
          <aside className="lg:w-[340px] shrink-0 min-h-0 flex flex-col rounded-2xl border border-border bg-card overflow-hidden">
            <div className="shrink-0 px-4 py-3 border-b border-border flex items-center justify-between">
              <p className="text-sm font-semibold">
                Live now{" "}
                <span className="text-muted-foreground font-normal">({sorted.length})</span>
              </p>
              <span className="text-[11px] text-muted-foreground">Ending soonest first</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain divide-y divide-border/60 max-h-[22rem] lg:max-h-none">
              {sorted.map((a) => (
                <LiveRow
                  key={a.id}
                  auction={a}
                  s={stats[a.id]}
                  users={users}
                  now={now}
                  t={t}
                  active={selected?.id === a.id}
                  onSelect={() => setOpenId(a.id)}
                />
              ))}
            </div>
          </aside>

          {/* Right: the selected auction in full. */}
          <div className="flex-1 min-w-0 min-h-[36rem] lg:min-h-0">
            <LiveAuctionMonitor
              key={selected?.id}
              auction={selected}
              users={users}
              bids={selectedDetail.bids || NONE}
              credits={selectedDetail.credits || NONE}
              txns={selectedDetail.txns || NONE}
              loading={!!selected && !detail[selected.id]}
              currency={currency}
              now={now}
              t={t}
              ending={ending === selected?.id}
              onEnd={() => endNow(selected)}
              onCancel={() => cancelNow(selected)}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function LiveRow({ auction: a, s, users, now, t, active, onSelect }) {
  const remaining = timeRemaining(a, now);
  const pct = Math.min(100, s.seatTarget ? (s.seated / s.seatTarget) * 100 : 0);
  const leaderId = s.isSealed ? s.closest?.user_id : a.highest_bidder_id;
  const leader = leaderId && users[leaderId];
  const amount = s.isSealed ? s.closest?.amount : a.current_price;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? "true" : undefined}
      className={cn(
        "w-full text-start px-4 py-3 space-y-2 transition-colors border-s-2",
        active ? "bg-accent/10 border-accent" : "border-transparent hover:bg-secondary/50",
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wide">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground min-w-0 truncate">
          <span className="w-1.5 h-1.5 rounded-full bg-destructive animate-pulse shrink-0" />
          {s.isSealed ? "Closest to Price" : "Ascending"} · R{s.round}
        </span>
        <span
          className={cn(
            "font-mono text-sm tabular-nums normal-case tracking-normal",
            remaining < 30_000
              ? "text-destructive"
              : remaining < 300_000
                ? "text-warning"
                : "text-foreground",
          )}
        >
          {formatCountdownCompact(remaining, t)}
        </span>
      </div>
      <p className="font-semibold text-sm truncate">
        {a.title} <TestBadge show={a.is_test} />
      </p>
      <div className="flex items-center gap-2">
        <div className="h-1.5 flex-1 rounded-full bg-secondary overflow-hidden">
          <div
            className={cn(
              "h-full rounded-full",
              s.seated >= s.seatTarget ? "bg-success" : "bg-info",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
        <span dir="ltr" className="text-[11px] tabular-nums text-muted-foreground shrink-0">
          {s.seated}/{s.seatTarget}
        </span>
      </div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="inline-flex items-center gap-1 min-w-0 text-muted-foreground">
          <Trophy className="w-3 h-3 shrink-0" />
          <span className="truncate">
            {leader ? leader.full_name || leader.email?.split("@")[0] : t.auction.noBids}
          </span>
          {leader && amount != null && (
            <span className="tabular-nums text-foreground font-medium">
              · {formatMoney(Number(amount))}
            </span>
          )}
        </span>
        <span className="inline-flex items-center gap-2 shrink-0 tabular-nums text-muted-foreground">
          <span className="inline-flex items-center gap-0.5">
            <Gavel className="w-3 h-3" />
            {s.live.length}
          </span>
          {s.burnedNumbers.length > 0 && (
            <span className="inline-flex items-center gap-0.5 text-warning">
              <Flame className="w-3 h-3" />
              {s.burnedNumbers.length}
            </span>
          )}
        </span>
      </div>
    </button>
  );
}

function Kpi({ icon: Icon, label, value, sub, tone, small }) {
  return (
    <div
      className={cn(
        "rounded-2xl border bg-card px-4 py-3",
        tone === "warning" ? "border-warning/30 bg-warning/5" : "border-border",
      )}
    >
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
        <Icon className={cn("w-3.5 h-3.5", tone === "warning" && "text-warning")} />
        {label}
      </p>
      <p
        dir="ltr"
        className={cn(
          "font-heading font-bold tabular-nums mt-1 truncate",
          small ? "text-sm" : "text-xl",
          tone === "warning" && "text-warning",
        )}
      >
        {value}
      </p>
      {sub && <p className="text-[11px] mt-0.5 truncate">{sub}</p>}
    </div>
  );
}
