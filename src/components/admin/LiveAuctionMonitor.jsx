import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Flame, Users, Gavel, Archive, Trophy, Target, Coins, AlertTriangle, ShieldAlert, Square, Ban, Tag } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import TestBadge from "@/components/admin/TestBadge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { closeQuota, isPaidExtraNumber, formatCountdownCompact } from "@/lib/auction";
import NumberPoolPanel, { useNumberPool } from "@/components/admin/NumberPoolPanel";

import { formatNumber } from "@/lib/currency";
const money = (n) => formatNumber(n);
const time = (d) => (d ? new Date(d).toLocaleString("en-GB") : "");
const NO_ROWS = [];

/** Hook form of computeLiveStats (memoized per auction + data). */
export function useLiveAuctionStats(auction, bids = NO_ROWS, credits = NO_ROWS, txns = NO_ROWS) {
  return useMemo(() => computeLiveStats(auction, bids, credits, txns), [auction, bids, credits, txns]);
}

/** Round stats for one live auction: participants, numbers, pool, leader, money. */
export function computeLiveStats(auction, bids = NO_ROWS, credits = NO_ROWS, txns = NO_ROWS) {
  const round = Number(auction?.round || 1);
  const isSealed = auction?.mode === "closest";
  const live = bids.filter((b) => !b.archived && Number(b.round || 1) === round);
  const archived = bids.filter((b) => b.archived || Number(b.round || 1) !== round);

  const creditsByUser = {};
  credits.filter((c) => Number(c.round || 1) === round).forEach((c) => {
    creditsByUser[c.user_id] = (creditsByUser[c.user_id] || 0) + Number(c.credits || 0);
  });

  // Paid extra numbers (pay-per-number wallet charges) of THIS round.
  const extraPaidByUser = {};
  const roundTxns = txns.filter((tx) => Number(tx.auction_round || 1) === round);
  roundTxns.filter(isPaidExtraNumber).forEach((tx) => {
    extraPaidByUser[tx.user_id] = (extraPaidByUser[tx.user_id] || 0) + 1;
  });

  const feesByUser = {};
  const spendByUser = {};
  let feeTotal = 0;
  let creditsSpendTotal = 0;
  let entryTotal = 0;
  // Only this round's money: a relaunched auction keeps older rounds' rows.
  roundTxns.forEach((tx) => {
    if (["pending", "failed", "cancelled"].includes(tx.status)) return;
    const amt = Math.abs(Number(tx.amount || 0));
    if (tx.type === "bid_fee") { feesByUser[tx.user_id] = (feesByUser[tx.user_id] || 0) + amt; feeTotal += amt; }
    if (tx.type === "bid_credits") { spendByUser[tx.user_id] = (spendByUser[tx.user_id] || 0) + amt; creditsSpendTotal += amt; }
    if (tx.type === "subscription") entryTotal += amt;
  });

  const baseQuota = Math.max(1, Number(auction?.bids_per_participant || 5));
  const seated = auction?.subscriber_ids || [];

  const participants = seated.map((uid) => {
    const mine = live.filter((b) => b.user_id === uid);
    const extra = (creditsByUser[uid] || 0) + (extraPaidByUser[uid] || 0);
    return {
      user_id: uid,
      bids: mine.sort((a, b) => Number(a.amount) - Number(b.amount)),
      used: mine.length,
      burned: mine.filter((b) => b.burned).length,
      extra,
      quota: isSealed ? baseQuota + extra : null,
      fees: feesByUser[uid] || 0,
      creditsSpend: spendByUser[uid] || 0,
      best: isSealed
        ? (mine.some((b) => !b.burned) ? Math.min(...mine.filter((b) => !b.burned).map((b) => Number(b.amount || 0))) : null)
        : (mine.length ? Math.max(...mine.map((b) => Number(b.amount || 0))) : null),
    };
  }).sort((a, b) => b.used - a.used);

  const burnedNumbers = [...new Set(live.filter((b) => b.burned).map((b) => Number(b.amount)))].sort((a, b) => a - b);

  // Number pool (integer cents): exactly 100 numbers per whole currency unit.
  let pool = null;
  if (isSealed) {
    const totalNumbers = Math.max(Math.round(Number(auction?.target_price || 0) * 100), 1);
    const usedNumbers = new Set(live.map((b) => Number(b.amount))).size;
    const freeNumbers = Math.max(totalNumbers - usedNumbers, 0);
    pool = {
      total: totalNumbers,
      used: usedNumbers,
      free: freeNumbers,
      freePct: Math.round((freeNumbers / totalNumbers) * 100),
    };
  }



  // Closest to Price leader: the highest unique (not cancelled) number below the price.
  let closest = null;
  if (isSealed) {
    const target = Number(auction?.target_price || 0);
    const valid = live.filter((b) => !b.burned && (!target || Number(b.amount) < target));
    if (valid.length) {
      closest = valid.reduce((best, b) => (Number(b.amount) > Number(best.amount) ? b : best), valid[0]);
    }
  }

  const target = closeQuota(auction);

  return {
    round, isSealed, live, archived, participants, burnedNumbers, closest, pool,
    seatTarget: target,

    // Closest to Price: only players with at least one valid number are active.
    seated: isSealed ? participants.filter((p) => p.used - p.burned > 0).length : seated.length,
    silent: participants.filter((p) => p.used === 0),
    totals: { feeTotal, creditsSpendTotal, entryTotal, creditsSold: participants.reduce((s, p) => s + p.extra, 0) },
  };
}

function Name({ users, id }) {
  const u = users?.[id];
  return <span className="truncate">{u ? (u.full_name || u.email?.split("@")[0]) : `…${String(id || "").slice(-6)}`}</span>;
}

function NumberChip({ bid, currency }) {
  return (
    <span
      title={time(bid.created_date)}
      className={cn(
        "inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs font-semibold tabular-nums",
        bid.burned
          ? "bg-warning/15 text-warning line-through"
          : "bg-info/10 text-info border border-info/15",
      )}
    >
      {bid.burned && <Flame className="w-3 h-3" />}
      {currency}{money(bid.amount)}
    </span>
  );
}

/**
 * Anti-collusion: accounts that joined or submitted from the same IP address in
 * this round. A review flag only; shared networks (family, office, mobile
 * carrier NAT) can explain it, so nothing is blocked automatically.
 */
function SharedIpPanel({ auctionId, round, enabled, revision }) {
  const { data, isPending, isError } = useQuery({
    queryKey: ["admin", "auctionIpFlags", auctionId, round, revision],
    enabled: !!auctionId && enabled,
    staleTime: 15_000,
    retry: false,
    queryFn: async () => {
      const res = await base44.functions.invoke("auctionIpFlags", { auction_id: auctionId, round });
      const d = res?.data || res;
      if (!d || d.error) throw new Error(String(d?.error || "ip_flags_unavailable"));
      return d;
    },
  });
  const flags = data?.flags || [];
  const names = data?.names || {};
  if (isError) return null; // no users.view capability: hide quietly
  return (
    <div className={cn("rounded-xl border p-4", flags.length ? "border-destructive/30 bg-destructive/5" : "border-border bg-card")}>
      <p className={cn("text-[11px] font-bold uppercase tracking-wide flex items-center gap-1.5", flags.length ? "text-destructive" : "text-muted-foreground")}>
        <ShieldAlert className="w-3.5 h-3.5" />Shared IP check
      </p>
      {isPending ? (
        <p className="mt-1 text-xs text-muted-foreground">Checking…</p>
      ) : flags.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">No two accounts have used the same IP address in this round.</p>
      ) : (
        <div className="mt-2 space-y-2">
          {flags.map((f) => (
            <div key={f.ip} className="rounded-lg bg-card px-3 py-2 text-xs">
              <p className="font-semibold tabular-nums" dir="ltr">
                {f.ip} · {f.accounts} accounts · {f.events} actions
              </p>
              <p className="mt-0.5 text-muted-foreground">
                {(f.user_ids || []).map((id) => names[id] || id).join(", ")}
              </p>
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">
            Review before confirming the winner. Same household or mobile network can share an IP.
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Full monitor for one live auction, drawn inline (Admin > Live monitor's
 * right-hand pane). On xl screens the round's players / bids take the main
 * column and the leader, number pool and alerts sit in a side column; each
 * column scrolls on its own so the pane always fills the space it is given.
 */
export default function LiveAuctionMonitor({
  auction, users = {}, bids = NO_ROWS, credits = NO_ROWS, txns = NO_ROWS, loading = false,
  currency = "$", now = Date.now(), ending = false, onEnd, onCancel, t,
}) {
  const s = useLiveAuctionStats(auction, bids, credits, txns);
  // While this auction's bids/credits are still loading, never say "none yet".
  const empty = (text) => <Empty text={loading ? "Loading…" : text} />;
  const [tab, setTab] = useState("participants");
  // Realtime bid events change the bid list, which re-reads the shared endpoint.
  const { pool: serverPool } = useNumberPool(auction?.id, {
    enabled: !!auction && auction?.mode === "closest",
    revision: bids.length + s.burnedNumbers.length,
  });
  // Optimistic local mirror until the first server response lands.
  const fallbackPool = useMemo(() => {
    if (!s.pool) return null;
    return {
      sealed: true,
      total_numbers: s.pool.total,
      used_numbers: s.pool.used,
      burned_numbers: s.burnedNumbers.length,
      free_numbers: s.pool.free,
      free_pct: s.pool.freePct,
      warn_pct: Number(auction?.pool_warn_pct ?? 20),
      warning: s.pool.freePct <= Number(auction?.pool_warn_pct ?? 20),
      floor_numbers: Math.max(Math.ceil(s.pool.total * 0.05), 3),
      min_round_minutes: Number(auction?.min_round_minutes ?? 0),
      end_time: auction?.end_time || null,
      earliest_end_time: null,
      projected_end_time: null,
      history: [],
    };
  }, [s.pool, s.burnedNumbers.length, auction]);

  if (!auction) {
    return (
      <div className="h-full rounded-2xl border border-dashed border-border grid place-items-center p-10 text-sm text-muted-foreground">
        Select a live auction to monitor it.
      </div>
    );
  }

  const archivedGroups = (() => {
    const m = new Map();
    s.archived.forEach((b) => {
      const r = Number(b.round || 1);
      if (!m.has(r)) m.set(r, []);
      m.get(r).push(b);
    });
    return [...m.entries()].sort((a, b) => b[0] - a[0]);
  })();

  const remaining = auction.end_time ? Math.max(0, new Date(auction.end_time).getTime() - now) : 0;
  const leaderId = s.isSealed ? s.closest?.user_id : auction.highest_bidder_id;
  const leaderAmount = s.isSealed ? s.closest?.amount : auction.current_price;

  return (
    <section className="h-full min-h-0 flex flex-col rounded-2xl border border-border bg-card overflow-hidden">
      {/* Title row: what it is, how long is left, the two staff actions. */}
      <header className="shrink-0 border-b border-border px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-bold uppercase tracking-wide">
            <span className="inline-flex items-center gap-1.5 text-destructive">
              <span className="w-1.5 h-1.5 rounded-full bg-destructive animate-pulse" />Live · Round {s.round}
            </span>
            <span className="text-muted-foreground">{s.isSealed ? "Closest to Price" : "Ascending"}</span>
          </p>
          <h2 className="font-heading text-xl font-bold mt-1 truncate">
            {auction.title} <TestBadge show={auction.is_test} />
          </h2>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-end">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Ends in</p>
            <p className={cn("font-mono text-2xl font-bold tabular-nums leading-tight",
              remaining < 30_000 ? "text-destructive" : remaining < 300_000 ? "text-warning" : "text-foreground")}>
              {formatCountdownCompact(remaining, t)}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Button size="sm" variant="destructive" className="gap-1.5" onClick={onEnd} disabled={ending}>
              <Square className="w-3.5 h-3.5" />{ending ? (t?.auction?.joining || "Working…") : (t?.admin?.live?.endNow || "End now")}
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10" onClick={onCancel} disabled={ending}>
              <Ban className="w-3.5 h-3.5" />{t?.admin?.lifecycle?.cancel || "Cancel"}
            </Button>
          </div>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain xl:overflow-hidden xl:grid xl:grid-cols-[minmax(0,1fr)_320px]">
        {/* Main column: headline numbers + who played what. */}
        <div className="min-h-0 p-5 space-y-5 xl:overflow-y-auto xl:overscroll-contain">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat icon={Users} label="Participants" value={`${s.seated} / ${s.seatTarget}`}
              hint={s.seated >= s.seatTarget ? "Minimum reached" : `${s.seatTarget - s.seated} more to close`}
              tone={s.seated >= s.seatTarget ? "success" : undefined} />
            <Stat icon={Gavel} label="Bids this round" value={s.live.length} hint={`${s.burnedNumbers.length} burned`} />
            <Stat icon={Coins} label="Fees collected" value={`${currency}${money(s.totals.feeTotal + s.totals.creditsSpendTotal)}`} hint={`${s.totals.creditsSold} extra numbers sold`} />
            {s.isSealed ? (
              <Stat icon={Target} label="Selling price" value={`${currency}${money(auction.target_price)}`} hint={auction.market_price ? `Market ${currency}${money(auction.market_price)}` : "Winner pays this price"} />
            ) : (
              <Stat icon={Trophy} label="Current bid" value={`${currency}${money(auction.current_price)}`} hint={users[auction.highest_bidder_id]?.full_name || "No bids yet"} />
            )}
          </div>

          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="w-full sm:w-auto">
              <TabsTrigger value="participants" className="flex-1 sm:flex-none">Participants ({s.participants.length})</TabsTrigger>
              <TabsTrigger value="bids" className="flex-1 sm:flex-none">All bids ({s.live.length})</TabsTrigger>
              <TabsTrigger value="archive" className="flex-1 sm:flex-none">Archive ({s.archived.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="participants" className="mt-4">
              {s.participants.length === 0 ? empty("No participants yet") : (
                <div className="rounded-xl border border-border overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-secondary/50 text-muted-foreground text-xs">
                      <tr>
                        <th className="text-start font-medium px-3 py-2">Player</th>
                        <th className="text-start font-medium px-3 py-2">Numbers</th>
                        <th className="text-end font-medium px-3 py-2 whitespace-nowrap">{s.isSealed ? "Used" : "Bids"}</th>
                        <th className="text-end font-medium px-3 py-2">Paid</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {s.participants.map((p) => (
                        <tr key={p.user_id} className={cn("align-top", p.used === 0 && "bg-warning/5", p.user_id === leaderId && "bg-success/5")}>
                          <td className="px-3 py-2.5 font-medium max-w-[180px]">
                            <span className="flex items-center gap-1.5 min-w-0">
                              {p.user_id === leaderId && <Trophy className="w-3.5 h-3.5 text-warning shrink-0" />}
                              <Name users={users} id={p.user_id} />
                            </span>
                          </td>
                          <td className="px-3 py-2.5">
                            {p.bids.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {p.bids.map((b) => <NumberChip key={b.id} bid={b} currency={currency} />)}
                              </div>
                            ) : <span className="text-xs text-warning">Joined, no bids yet</span>}
                          </td>
                          <td dir="ltr" className="px-3 py-2.5 text-end tabular-nums whitespace-nowrap">
                            <b>{p.used}</b>{p.quota != null && <span className="text-muted-foreground">/{p.quota}</span>}
                            {p.extra > 0 && <span className="block text-[11px] text-info">+{p.extra} extra</span>}
                            {p.burned > 0 && <span className="block text-[11px] text-warning">{p.burned} burned</span>}
                          </td>
                          <td dir="ltr" className="px-3 py-2.5 text-end tabular-nums whitespace-nowrap text-muted-foreground">
                            {currency}{money(p.fees + p.creditsSpend)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </TabsContent>

            <TabsContent value="bids" className="mt-4">
              {s.live.length === 0 ? empty("No bids yet") : <BidRows rows={s.live} users={users} currency={currency} />}
            </TabsContent>

            <TabsContent value="archive" className="mt-4 space-y-4">
              {archivedGroups.length === 0 ? empty("No archived rounds") : archivedGroups.map(([round, rows]) => (
                <div key={round} className="space-y-1.5">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
                    <Archive className="w-3.5 h-3.5" />Round {round} · {rows.length} bids
                  </p>
                  <BidRows rows={rows} users={users} currency={currency} />
                </div>
              ))}
            </TabsContent>
          </Tabs>
        </div>

        {/* Side column: who is winning, the pool, and anything to look at. */}
        <aside className="min-h-0 p-5 space-y-4 border-t border-border bg-secondary/20 xl:border-t-0 xl:border-s xl:overflow-y-auto xl:overscroll-contain">
          <div className="rounded-xl border border-border bg-card p-4">
            <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 text-warning" />{s.isSealed ? "Highest unique number" : "Leader"}
            </p>
            {leaderId ? (
              <>
                <p className="font-heading text-2xl font-bold tabular-nums mt-1" dir="ltr">{currency}{money(leaderAmount)}</p>
                <p className="text-sm font-medium truncate"><Name users={users} id={leaderId} /></p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground mt-1">
                {s.isSealed ? "No valid number under the selling price yet" : "No bids yet"}
              </p>
            )}
          </div>

          {/* Server-sourced pool: total / burned / free, chart + low-pool alert. */}
          <NumberPoolPanel pool={serverPool || fallbackPool} />

          <SharedIpPanel auctionId={auction.id} round={s.round} enabled revision={bids.length} />

          {s.burnedNumbers.length > 0 && (
            <div className="rounded-xl border border-warning/25 bg-warning/10 p-4">
              <p className="text-[11px] font-bold uppercase tracking-wide text-warning flex items-center gap-1.5 mb-2">
                <Flame className="w-3.5 h-3.5" />Burned numbers ({s.burnedNumbers.length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {s.burnedNumbers.map((n) => (
                  <span key={n} className="rounded-lg bg-card px-2 py-0.5 text-xs font-bold tabular-nums text-warning line-through border border-warning/25">
                    {currency}{money(n)}
                  </span>
                ))}
              </div>
            </div>
          )}

          {s.silent.length > 0 && (
            <div className="rounded-xl border border-warning/25 bg-warning/10 p-3 text-sm text-warning flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{s.silent.length} participant{s.silent.length > 1 ? "s" : ""} joined but haven't bid yet.</span>
            </div>
          )}

          <div className="rounded-xl border border-border bg-card p-4 space-y-2 text-sm">
            <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5" />Round money
            </p>
            <Line label="Entry fees" value={`${currency}${money(s.totals.entryTotal)}`} />
            <Line label="Bid fees" value={`${currency}${money(s.totals.feeTotal)}`} />
            <Line label="Extra numbers" value={`${currency}${money(s.totals.creditsSpendTotal)}`} />
            <div className="border-t border-border pt-2">
              <Line label="Total" value={`${currency}${money(s.totals.entryTotal + s.totals.feeTotal + s.totals.creditsSpendTotal)}`} strong />
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}

function Line({ label, value, strong }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={strong ? "font-semibold" : "text-muted-foreground"}>{label}</span>
      <span dir="ltr" className={cn("tabular-nums", strong && "font-bold")}>{value}</span>
    </div>
  );
}

function BidRows({ rows, users, currency }) {
  const sorted = [...rows].sort((a, b) => new Date(b.created_date) - new Date(a.created_date));
  return (
    <div className="rounded-xl border border-border divide-y divide-border/60">
      {sorted.map((b, i) => (
        <div key={b.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
          <span className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 shrink-0 rounded-full bg-secondary text-muted-foreground text-xs font-bold grid place-items-center">
              {sorted.length - i}
            </span>
            <Name users={users} id={b.user_id} />
            {b.burned && (
              <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-bold text-warning">
                <Flame className="w-3 h-3" />Burned
              </span>
            )}
          </span>
          <span className="shrink-0 text-end">
            <span className={cn("font-semibold tabular-nums", b.burned && "line-through text-muted-foreground")}>
              {currency}{money(b.amount)}
            </span>
            <span className="block text-[11px] text-muted-foreground">{time(b.created_date)}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function Stat({ icon: Icon, label, value, hint, tone }) {
  return (
    <div className="rounded-xl border border-border bg-background/60 p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
        <Icon className="w-3.5 h-3.5" />{label}
      </p>
      <p dir="ltr" className={cn("font-heading text-xl font-bold mt-1 tabular-nums truncate", tone === "success" && "text-success")}>{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground truncate">{hint}</p>}
    </div>
  );
}

function Empty({ text }) {
  return <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{text}</p>;
}
