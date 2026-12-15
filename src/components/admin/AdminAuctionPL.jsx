import React, { useMemo, useState } from "react";
import {
  ArrowLeft, ArrowRight, Coins, DollarSign, Download, Gavel, Package, Percent,
  RefreshCw, Search, Ticket, TrendingDown, TrendingUp, Trophy, Wallet
} from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useAdminData, useAdminPage, adminPageQuery, adminRpc, fetchAllRows, firstPage, warmAdmin } from "@/lib/queries/admin";
import { adminKeys } from "@/lib/queries/keys";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import AdminPagination from "@/components/admin/AdminPagination";
import { useI18n } from "@/lib/i18n";
import { useCurrency } from "@/lib/currency";
import { formatDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const num = (n) => Number(n) || 0;
const abs = (n) => Math.abs(num(n));

/** wallet_transactions.type -> revenue bucket for this auction */
const FEE_TYPES = {
  subscription: "entryFees",
  bid_fee: "bidFees",
  bid_credits: "extraBids",
  winning_bid: "winnerPayment",
};

function Kpi({ icon: Icon, label, value, hint, tone = "default" }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="flex items-center gap-2 text-muted-foreground text-xs font-medium">
        <Icon className="w-4 h-4 shrink-0" />
        <span className="truncate">{label}</span>
      </div>
      <p className={cn(
        "mt-2 text-xl font-semibold tabular-nums",
        tone === "good" && "text-success",
        tone === "bad" && "text-destructive"
      )}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * Per-auction profitability page: deposits made by its participants, every bid,
 * the fees the platform collected, the winner and what is still owed.
 */

const LIST_FIELDS = "id,title,status,mode,winner_id,winner_name,subscriber_ids,entry_fee,cost_price,other_cost,created_date";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Paged, searched auction list. A full id matches exactly; other text searches title and winner. */
const listFilters = (term) => ({
  fields: LIST_FIELDS,
  sort: "-created_date",
  ...(UUID.test(term) ? { where: { id: term } } : { search: { columns: ["title", "winner_name"], term } }),
});

/** All cost lines of one auction (batched, no row cap). */
const fetchCostItems = (auctionId) =>
  fetchAllRows("AuctionCostItem", { where: { auction_id: auctionId }, sort: "-created_date" }).catch(() => []);

/** Route loader: the first page of the auction list. */
export const prefetch = (qc) => {
  const params = firstPage(listFilters(""));
  return warmAdmin(qc, adminPageQuery("Auction", adminKeys.auctionPLList(params), params));
};

export default function AdminAuctionPL() {
  const { t } = useI18n();
  const { format } = useCurrency();
  const L = t.admin.auctionPl || {};
  const Back = ArrowLeft;

  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null);

  const term = useDebouncedValue(search.trim());
  const list = useAdminPage("Auction", adminKeys.auctionPLList, listFilters(term));
  const { rows: filtered, isPending: listLoading } = list;

  // One cached P&L file per auction: reopening an auction is instant.
  // Fees, deposits, bid counts and the per-participant roll-up are summed in
  // Postgres (admin_auction_pl), so no bid or transaction rows are downloaded.
  const detailQuery = useAdminData(
    adminKeys.auctionPLDetail(selected),
    async () => {
      const auctionId = selected;
      const [auction, pl, costItems, override, winnerPays] = await Promise.all([
        base44.entities.Auction.get(auctionId),
        adminRpc("admin_auction_pl", { _auction_id: auctionId }),
        fetchCostItems(auctionId),
        base44.entities.AuctionFinanceOverride.filter({ auction_id: auctionId }, "-created_date", 1).catch(() => []),
        base44.entities.WinnerPayment.filter({ auction_id: auctionId }, "-created_date", 1).catch(() => []),
      ]);
      return {
        auction,
        pl: pl || {},
        costItems: costItems || [],
        override: (override || [])[0] || null,
        winnerPays: winnerPays || [],
      };
    },
    { enabled: !!selected },
  );
  const detail = selected ? detailQuery.data ?? null : null;
  const loading = !!selected && detailQuery.isFetching;
  const refreshedAt = detailQuery.dataUpdatedAt ? new Date(detailQuery.dataUpdatedAt) : null;
  const loadDetail = () => detailQuery.refresh();


  /** Money model for the selected auction. */
  const model = useMemo(() => {
    if (!detail) return null;
    const { auction, pl, costItems, override } = detail;
    const fees = { entryFees: 0, bidFees: 0, extraBids: 0, winnerPayment: 0, refunds: 0 };
    for (const k of Object.keys(fees)) fees[k] = num(pl.fees?.[k]);

    const incomeAdjust = num(override?.income_adjust);
    const income = fees.entryFees + fees.bidFees + fees.extraBids + fees.winnerPayment + incomeAdjust;

    const items = { entry: 0, bid: 0, other: 0, total: 0 };
    for (const i of costItems) {
      const kind = ["entry", "bid", "other"].includes(i.kind) ? i.kind : "other";
      items[kind] += abs(i.amount);
      items.total += abs(i.amount);
    }

    const hasWinner = !!(auction.winner_id || auction.winner_name);
    const productCost = hasWinner
      ? num(override?.cost_price ?? auction.cost_price)
      : 0;
    const otherCost = hasWinner ? num(override?.other_cost ?? auction.other_cost) : 0;
    const costs = productCost + otherCost + items.total + fees.refunds;
    const net = income - costs;

    const depositTotal = num(pl.deposits?.confirmed);
    const depositPending = num(pl.deposits?.pending);
    const bidCount = num(pl.bids?.live);
    const burned = num(pl.bids?.burned);
    const archivedBids = num(pl.bids?.archived);

    // Per-participant roll-up (bids placed, fees paid, deposits funded), built in SQL.
    const seats = (pl.seats || []).map((x) => ({
      userId: x.userId, name: x.name || x.userId,
      bids: num(x.bids), burned: num(x.burned), fees: num(x.fees), deposits: num(x.deposits), last: x.last || null,
    }));

    const winnerPay = detail.winnerPays[0] || null;
    const awaiting = winnerPay && winnerPay.status !== "paid" ? num(winnerPay.amount) : 0;

    return {
      auction, fees, incomeAdjust, income, items, productCost, otherCost, costs, net,
      margin: income > 0 ? (net / income) * 100 : 0,
      roi: costs > 0 ? (net / costs) * 100 : null,
      depositTotal, depositPending,
      bidCount, burned, archivedBids,
      seats, hasWinner, winnerPay, awaiting,
      incomePerSeat: seats.length ? income / seats.length : 0,
    };
  }, [detail]);

  const exportCsv = () => {
    if (!model) return;
    const head = ["metric", "value"];
    const rows = [
      ["auction_id", model.auction.id],
      ["title", model.auction.title || ""],
      ["status", model.auction.status || ""],
      ["mode", model.auction.mode || ""],
      ["participants", model.seats.length],
      ["participant_deposits", model.depositTotal.toFixed(2)],
      ["entry_fees", model.fees.entryFees.toFixed(2)],
      ["bid_fees", model.fees.bidFees.toFixed(2)],
      ["extra_bids", model.fees.extraBids.toFixed(2)],
      ["winner_payment", model.fees.winnerPayment.toFixed(2)],
      ["refunds", model.fees.refunds.toFixed(2)],
      ["gross_income", model.income.toFixed(2)],
      ["product_cost", model.productCost.toFixed(2)],
      ["other_cost", model.otherCost.toFixed(2)],
      ["cost_items", model.items.total.toFixed(2)],
      ["total_cost", model.costs.toFixed(2)],
      ["net_profit", model.net.toFixed(2)],
      ["margin_pct", model.margin.toFixed(1)],
      ["bids", model.bidCount],
      ["burned_bids", model.burned],
      ["winner", model.auction.winner_name || ""],
      ["awaiting_winner_payment", model.awaiting.toFixed(2)],
    ];
    const csv = [head.join(","), ...rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `auction-pl-${model.auction.id.slice(0, 8)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /* ------------------------------- list view ------------------------------ */
  if (!selected) {
    return (
      // admin-fill / admin-table-card: the table fills the visible height (src/styles.css).
      <div className="space-y-4 admin-fill">
        <div className="admin-page-header flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="absolute start-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={L.searchPlaceholder || "Search by title, winner or ID"}
              className="h-9 rounded-lg ps-9"
            />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">{list.total} {"auctions"}</span>
        </div>

        <div className="admin-table-card rounded-2xl border border-border bg-card overflow-hidden">
          <div className="admin-table-scroll">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-muted-foreground">
                <tr>
                  <th className="text-start font-medium px-4 py-3">{L.auction || "Auction"}</th>
                  <th className="text-start font-medium px-4 py-3 hidden sm:table-cell">{L.winner || "Winner"}</th>
                  <th className="text-start font-medium px-4 py-3 hidden md:table-cell">{L.participantsCol || "Participants"}</th>
                  <th className="text-start font-medium px-4 py-3">{"Status"}</th>
                  <th className="text-end font-medium px-4 py-3 hidden md:table-cell">{"Created"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {listLoading ? null : list.total === 0 ? (
                  <tr><td colSpan={5} className="p-10 text-center text-muted-foreground">{L.empty || "No auctions found."}</td></tr>
                ) : filtered.map((a) => (
                  <tr key={a.id} onClick={() => setSelected(a.id)} className="cursor-pointer hover:bg-secondary/40 transition-colors">
                    <td className="px-4 py-3 max-w-[320px]">
                      <p className="font-medium truncate">{a.title || a.id.slice(0, 8)}</p>
                      <p className="text-xs text-muted-foreground font-mono">{a.id.slice(0, 8)}</p>
                    </td>
                    <td className="px-4 py-3 hidden sm:table-cell max-w-[200px] truncate">{a.winner_name || <span className="text-muted-foreground">—</span>}</td>
                    <td className="px-4 py-3 hidden md:table-cell tabular-nums">{(a.subscriber_ids || []).length}</td>
                    <td className="px-4 py-3"><Badge variant="secondary" className="text-[10px] uppercase">{a.status}</Badge></td>
                    <td className="px-4 py-3 text-end text-xs text-muted-foreground whitespace-nowrap hidden md:table-cell">{formatDateTime(a.created_date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AdminPagination {...list.pagination} />
        </div>
      </div>
    );
  }

  /* ------------------------------ detail view ----------------------------- */
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <button
            onClick={() => setSelected(null)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <Back className="w-3.5 h-3.5" />{L.backToList || "All auctions"}
          </button>
          <h2 className="mt-1 font-display text-xl font-semibold truncate">
            {model?.auction.title || (L.title || "Auction profit & loss")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {model ? `${model.auction.status} · ${model.auction.mode}` : "…"}
            {refreshedAt && <span className="ms-1 opacity-70">· {formatDateTime(refreshedAt)}</span>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => loadDetail(selected)} disabled={loading}>
            <RefreshCw className={cn("w-4 h-4 me-1.5", loading && "animate-spin")} />
            {t.common?.refresh || "Refresh"}
          </Button>
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!model}>
            <Download className="w-4 h-4 me-1.5" />CSV
          </Button>
        </div>
      </div>

      {!model ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi
              icon={Wallet}
              label={L.deposits || "Participant deposits"}
              value={format(model.depositTotal)}
              hint={model.depositPending > 0 ? `${L.pending || "Pending"} ${format(model.depositPending)}` : (L.confirmed || "confirmed")}
            />
            <Kpi
              icon={DollarSign}
              label={L.grossIncome || "Gross income"}
              value={format(model.income)}
              hint={`${L.incomePerSeat || "Per participant"} ${format(model.incomePerSeat)}`}
            />
            <Kpi
              icon={Package}
              label={L.totalCost || "Total cost"}
              value={format(model.costs)}
              tone="bad"
              hint={`${L.productCost || "Product"} ${format(model.productCost)} · ${L.refunds || "Refunds"} ${format(model.fees.refunds)}`}
            />
            <Kpi
              icon={model.net >= 0 ? TrendingUp : TrendingDown}
              label={L.netProfit || "Net profit"}
              value={format(model.net)}
              tone={model.net >= 0 ? "good" : "bad"}
              hint={`${L.margin || "Margin"} ${model.margin.toFixed(1)}%${model.roi === null ? "" : ` · ROI ${model.roi.toFixed(1)}%`}`}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Kpi icon={Ticket} label={L.entryFees || "Entry fees"} value={format(model.fees.entryFees)} />
            <Kpi icon={Gavel} label={L.bidFees || "Bid fees"} value={format(model.fees.bidFees)} hint={`${model.bidCount} ${L.bids || "bids"} · ${model.burned} ${L.burned || "burned"}`} />
            <Kpi icon={Coins} label={L.extraBids || "Extra bids sold"} value={format(model.fees.extraBids)} />
            <Kpi icon={Percent} label={L.winnerPayment || "Winner payment"} value={format(model.fees.winnerPayment)} hint={model.awaiting > 0 ? `${L.awaiting || "Awaiting"} ${format(model.awaiting)}` : undefined} />
          </div>

          <div className="rounded-2xl border border-border bg-card p-5">
            <div className="flex items-center gap-2">
              <Trophy className="w-4 h-4 text-warning" />
              <h3 className="font-semibold">{L.winner || "Winner"}</h3>
            </div>
            {model.hasWinner ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <div>
                  <p className="text-xs text-muted-foreground">{L.winner || "Winner"}</p>
                  <p className="text-sm font-medium">{model.auction.winner_name || model.auction.winner_id}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{L.winnerPayment || "Winner payment"}</p>
                  <p className="text-sm font-medium tabular-nums">
                    {model.winnerPay ? format(num(model.winnerPay.amount)) : format(model.fees.winnerPayment)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">{L.paymentStatus || "Payment status"}</p>
                  <Badge
                    variant="secondary"
                    className={cn(
                      "mt-0.5 text-[10px]",
                      model.winnerPay?.status === "paid" ? "bg-success/15 text-success" : "bg-warning/15 text-warning"
                    )}
                  >
                    {model.winnerPay?.status || (model.fees.winnerPayment > 0 ? "paid" : "pending")}
                  </Badge>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">{L.noWinner || "This auction has no winner yet, so product cost is not counted."}</p>
            )}
          </div>

          <div className="rounded-2xl border border-border bg-card overflow-hidden">
            <div className="px-5 py-4 border-b border-border">
              <h3 className="font-semibold">{L.perParticipant || "Per participant"}</h3>
              <p className="text-xs text-muted-foreground">
                {L.perParticipantHint || "Bids placed, fees collected and wallet deposits for every seat."}
              </p>
            </div>
            <div className="admin-table-scroll">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-start font-medium px-4 py-2">{L.participant || "Participant"}</th>
                    <th className="text-end font-medium px-4 py-2">{L.bids || "Bids"}</th>
                    <th className="text-end font-medium px-4 py-2">{L.burned || "Burned"}</th>
                    <th className="text-end font-medium px-4 py-2">{L.feesPaid || "Fees paid"}</th>
                    <th className="text-end font-medium px-4 py-2">{L.deposits || "Deposits"}</th>
                    <th className="text-end font-medium px-4 py-2">{L.lastBid || "Last bid"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {model.seats.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-6 text-center text-muted-foreground">{L.noSeats || "No participants yet."}</td></tr>
                  ) : model.seats.map((s) => (
                    <tr key={s.userId}>
                      <td className="px-4 py-2 truncate max-w-[220px]">{s.name}</td>
                      <td className="px-4 py-2 text-end tabular-nums">{s.bids}</td>
                      <td className="px-4 py-2 text-end tabular-nums text-warning">{s.burned || "—"}</td>
                      <td className="px-4 py-2 text-end tabular-nums">{format(s.fees)}</td>
                      <td className="px-4 py-2 text-end tabular-nums text-muted-foreground">{format(s.deposits)}</td>
                      <td className="px-4 py-2 text-end text-xs text-muted-foreground">{s.last ? formatDateTime(s.last) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
