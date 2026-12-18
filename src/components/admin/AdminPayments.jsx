import React, { useState, useCallback, useMemo } from "react";
import { Wallet, Plus, Minus, Receipt, TrendingUp, SlidersHorizontal } from "lucide-react";
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid,
} from "recharts";
import { base44 } from "@/api/base44Client";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { adminKeys } from "@/lib/queries/keys";
import {
  useAdminData,
  useAdminUsersByIds,
  adminSection,
  adminRpc,
  warmAdmin,
  warmLabels,
  isLabelLoading,
} from "@/lib/queries/admin";
import LabelPlaceholder from "@/components/admin/LabelPlaceholder";
import AdminPagination from "@/components/admin/AdminPagination";
import AdminTopupApprovals, { prefetchTopups } from "@/components/admin/AdminTopupApprovals";
import TransactionDetailsDialog, { TxStatus } from "@/components/admin/TransactionDetailsDialog";
import { useI18n } from "@/lib/i18n";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogClose,
  DialogForm,
} from "@/components/ui/dialog";
import SelectField from "@/components/ui/select-field";

import { formatMoney } from "@/lib/currency";
const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const NONE = [];

const CHART_DAYS = 30;
const viewerTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/** Totals over the whole ledger, the 30-day chart and the approvals queue, summed in Postgres. */
const loadSummary = async () => {
  const res = await adminRpc("admin_payments_summary", { _days: CHART_DAYS, _tz: viewerTz() });
  return { deposits: 0, fees: 0, adjustments: 0, daily: [], pending: [], ...(res || {}) };
};

/** Recipient picker for a manual adjustment, loaded only when the dialog opens. */
const pickerQuery = () =>
  adminSection(
    adminKeys.paymentsUserPicker(),
    async () =>
      (await base44.entities.User.listFields("id, full_name, email", "full_name", 2000)) || [],
    { staleTime: 60_000 },
  );

const fetchPage = (page, pageSize, typeFilter) =>
  base44.entities.WalletTransaction.page({
    page,
    pageSize,
    sort: "-created_date",
    where: typeFilter === "all" ? {} : { type: typeFilter },
  });

const FIRST_PAGE = [1, 25, "all"];
const pageKey = (page, pageSize, typeFilter) =>
  adminKeys.paymentsPage({ page, pageSize, typeFilter });

/** Route loader: the summary, the approvals queue, and the first table page with its names. */
export const prefetch = async (qc) => {
  const [, first] = await Promise.all([
    warmAdmin(qc, adminSection(adminKeys.paymentsSummary(), loadSummary)),
    warmAdmin(
      qc,
      adminSection(pageKey(...FIRST_PAGE), () => fetchPage(...FIRST_PAGE)),
    ).then(([p]) => p),
    prefetchTopups(qc),
  ]);
  await warmLabels(qc, first?.rows, { users: ["user_id"] });
};

export default function AdminPayments() {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [typeFilter, setTypeFilter] = useState("all");
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ userId: "", amount: "", reason: "", dir: "credit" });
  const [detailsId, setDetailsId] = useState(null);

  // /admin/payments?txn=<id> (the link in Telegram alerts): a waiting top-up opens its
  // review, anything else its details. Closing the dialog drops the id from the address.
  const { txn: linkedId } = useSearch({ strict: false });
  const navigate = useNavigate();
  const { data: linked } = useQuery({
    queryKey: adminKeys.paymentsOne(linkedId),
    queryFn: async () => (await base44.entities.WalletTransaction.filter({ id: linkedId }, "", 1))?.[0] || null,
    enabled: !!linkedId,
  });
  const linkedTxn = linkedId ? linked || null : null;
  const linkedWaiting = linkedTxn?.type === "topup" && linkedTxn.status === "pending";
  const closeLinked = () => {
    if (linkedId) navigate({ to: "/admin/$section", params: { section: "payments" }, search: {}, replace: true });
  };

  /**
   * Summary/chart data uses a light projection (three columns) while the table
   * itself is paginated in Postgres, so this screen stays fast as the ledger grows.
   */
  const summary = useAdminData(adminKeys.paymentsSummary(), loadSummary);
  const loading = summary.isPending;
  const { data: users = NONE } = useQuery({ ...pickerQuery(), enabled: dialog });

  // One cached page per (page, size, type); the previous page stays on screen
  // while the next one loads.
  const pageQuery = useAdminData(
    pageKey(page, pageSize, typeFilter),
    () => fetchPage(page, pageSize, typeFilter),
    { placeholderData: keepPreviousData },
  );
  const rows = pageQuery.data?.rows ?? NONE;
  const total = pageQuery.data?.total ?? 0;
  const tableLoading = pageQuery.isFetching;

  // Refreshes both the summary and every cached page.
  const qc = useQueryClient();
  const load = useCallback(() => qc.invalidateQueries({ queryKey: adminKeys.paymentsAll() }), [qc]);
  const loadPage = useCallback(() => {}, []);

  // Money totals only count settled records (summed on the server): pending and failed top-ups are not income.
  const stats = {
    deposits: Number(summary.data?.deposits || 0),
    fees: Number(summary.data?.fees || 0),
    adjustments: Number(summary.data?.adjustments || 0),
  };

  const chartData = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = [];
    const byKey = {};
    for (let i = CHART_DAYS - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const k = dayKey(d);
      const item = { label: `${d.getDate()}/${d.getMonth() + 1}`, deposits: 0, fees: 0 };
      days.push(item);
      byKey[k] = item;
    }
    // Server buckets are "YYYY-MM-DD" in the viewer's time zone, the same as dayKey().
    (summary.data?.daily || []).forEach((d) => {
      const item = byKey[String(d.day).slice(0, 10)];
      if (!item) return;
      item.deposits += Number(d.deposits || 0);
      item.fees += Number(d.fees || 0);
    });
    return days;
  }, [summary.data]);

  // Names for the approvals queue and the ledger page on screen.
  const userMap = useAdminUsersByIds(rows.map((x) => x.user_id));

  const apply = async () => {
    const amt = parseFloat(form.amount);
    if (!form.userId) return toast.error(t.admin.payments.user);
    if (!amt || amt <= 0) return toast.error(t.admin.payments.amount);
    setBusy(true);
    try {
      const signed = form.dir === "credit" ? Math.abs(amt) : -Math.abs(amt);
      await base44.entities.WalletTransaction.create({
        user_id: form.userId,
        type: "adjustment",
        amount: signed,
        description: `${form.dir === "credit" ? t.admin.payments.credit : t.admin.payments.debit} — ${form.reason || "-"}`,
        notes: form.reason,
      });
      toast.success(t.admin.payments.added);
      setDialog(false);
      setForm({ userId: "", amount: "", reason: "", dir: "credit" });
      load();
      loadPage();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return null;

  const cards = [
    {
      icon: Wallet,
      label: t.admin.payments.totalDeposits,
      value: formatMoney(stats.deposits),
      tint: "bg-success/10 text-success",
    },
    {
      icon: Receipt,
      label: t.admin.payments.entryFees,
      value: formatMoney(stats.fees),
      tint: "bg-destructive/10 text-destructive",
    },
    {
      icon: SlidersHorizontal,
      label: t.admin.payments.adjustments,
      value: formatMoney(stats.adjustments),
      tint: "bg-info/10 text-info",
    },
  ];

  // Readable, capitalized name for every transaction type ("bid_fee" -> "Bid fee").
  const typeLabel = (type) =>
    ({
      topup: t.admin.payments.typeTopup,
      subscription: t.admin.payments.typeSubscription,
      adjustment: t.admin.payments.typeAdjustment,
      bid_fee: "Bid fee",
      bid_credits: "Extra numbers",
      winning_bid: "Winning bid",
      refund: "Refund",
    })[type] || String(type || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

  return (
    <div className="space-y-3">
      <div className="grid sm:grid-cols-3 gap-3">
        {cards.map((c) => (
          <div
            key={c.label}
            className="rounded-2xl border border-border bg-card p-4 flex items-center gap-3"
          >
            <div className={`w-10 h-10 rounded-xl grid place-items-center ${c.tint}`}>
              <c.icon className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">{c.label}</p>
              <p className="font-display text-xl font-bold truncate">{c.value}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Top-ups waiting for staff (compact list; full request in a dialog). */}
      <AdminTopupApprovals linked={linkedWaiting ? linkedTxn : null} onCloseLinked={closeLinked} />

      <div className="rounded-2xl border border-border bg-card p-4 space-y-3">
        <h3 className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <TrendingUp className="w-4 h-4" />
          {t.admin.payments.totalDeposits} · {t.admin.payments.entryFees}
        </h3>
        <div className="h-[220px]">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ left: -12, right: 8, top: 4, bottom: 0 }}>
              <defs>
                <linearGradient id="gDep" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="hsl(var(--success))" stopOpacity={0.25} />
                  <stop offset="100%" stopColor="hsl(var(--success))" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="gFee" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="hsl(var(--destructive))" stopOpacity={0.25} />
                  <stop offset="100%" stopColor="hsl(var(--destructive))" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis
                dataKey="label"
                interval={5}
                tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                tickLine={false}
                axisLine={{ stroke: "hsl(var(--border))" }}
              />
              <YAxis
                tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                tickLine={false}
                axisLine={false}
                width={40}
              />
              <Tooltip
                contentStyle={{
                  background: "hsl(var(--card))",
                  border: "1px solid hsl(var(--border))",
                  borderRadius: 12,
                  fontSize: 12,
                }}
                formatter={(v) => formatMoney(v)}
              />
              <Area
                type="monotone"
                dataKey="deposits"
                stroke="hsl(var(--success))"
                strokeWidth={2}
                fill="url(#gDep)"
                dot={false}
              />
              <Area
                type="monotone"
                dataKey="fees"
                stroke="hsl(var(--destructive))"
                strokeWidth={2}
                fill="url(#gFee)"
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="rounded-2xl border border-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2">
          <h3 className="font-heading text-lg font-semibold me-auto">{t.admin.payments.transactions}</h3>
          <SelectField
            value={typeFilter}
            onChange={(e) => {
              setTypeFilter(e.target.value);
              setPage(1);
            }}
            className="h-9 rounded-lg border border-input bg-background px-3 text-sm"
          >
            <option value="all">{"All types"}</option>
            {["topup", "subscription", "adjustment", "bid_fee", "bid_credits", "winning_bid", "refund"].map((v) => (
              <option key={v} value={v}>{typeLabel(v)}</option>
            ))}
          </SelectField>
          <Button size="sm" onClick={() => setDialog(true)} className="gap-1.5 px-4 text-xs">
            <Plus className="w-3.5 h-3.5" />
            {t.admin.payments.manualTitle}
          </Button>
        </div>
        {total === 0 && !tableLoading ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            {t.admin.payments.noTx}
          </div>
        ) : (
          <div className="admin-table-scroll">
            <table className="w-full text-sm">
              <thead className="bg-secondary/50 text-muted-foreground">
                <tr>
                  <th className="text-start font-medium px-4 py-3">{t.admin.payments.colUser}</th>
                  <th className="text-start font-medium px-4 py-3">{t.admin.payments.colType}</th>
                  <th className="text-end font-medium px-4 py-3">{t.admin.payments.colAmount}</th>
                  <th className="text-start font-medium px-4 py-3">{t.admin.payments.colStatus}</th>
                  <th className="text-start font-medium px-4 py-3">{t.admin.payments.colNote}</th>
                  <th className="text-start font-medium px-4 py-3">{t.admin.payments.colDate}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((x) => {
                  const u = userMap[x.user_id];
                  return (
                    <tr key={x.id} className="hover:bg-secondary/30">
                      <td className="px-4 py-3 font-medium">
                        {isLabelLoading(userMap, x.user_id) ? (
                          <LabelPlaceholder />
                        ) : (
                          <button
                            type="button"
                            onClick={() => setDetailsId(x.id)}
                            className="text-start font-medium text-primary hover:underline focus-visible:underline focus-visible:outline-none"
                            aria-label={t.admin.payments.openDetails.replace("{name}", u?.full_name || u?.email || "")}
                          >
                            {u ? u.full_name || u.email : `…${x.user_id?.slice(-4)}`}
                          </button>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <Badge>{typeLabel(x.type)}</Badge>
                      </td>
                      <td
                        className={`px-4 py-3 text-end font-semibold ${(x.amount || 0) >= 0 ? "text-success" : "text-destructive"}`}
                      >
                        {(x.amount || 0) >= 0 ? "+" : ""}
                        {formatMoney(Math.abs(x.amount || 0))}
                      </td>
                      <td className="px-4 py-3">
                        <TxStatus txn={x} />
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {x.description || x.notes || "—"}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                        {new Date(x.created_date).toLocaleDateString("en-GB")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {/* Outside the scroll box, so it stays visible under the table. */}
        {!(total === 0 && !tableLoading) && (
          <AdminPagination
            page={page}
            pageSize={pageSize}
            total={total}
            onPage={setPage}
            onPageSize={(n) => {
              setPageSize(n);
              setPage(1);
            }}
          />
        )}
      </div>

      <TransactionDetailsDialog
        txn={detailsId ? rows.find((r) => r.id === detailsId) || null : linkedWaiting ? null : linkedTxn}
        typeLabel={typeLabel}
        onOpenChange={(o) => { if (!o) { setDetailsId(null); closeLinked(); } }}
        onUpdate={load}
      />

      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent>
          <DialogForm
            onSubmit={(e) => {
              e.preventDefault();
              apply();
            }}
          >
            <DialogHeader>
              <DialogTitle>{t.admin.payments.manualTitle}</DialogTitle>
            </DialogHeader>
            <div className="grid gap-4">
              <div>
                <Label htmlFor="payment-f1">{t.admin.payments.user}</Label>
                <SelectField
                  id="payment-f1"
                  value={form.userId}
                  onChange={(e) => setForm({ ...form, userId: e.target.value })}
                  className="w-full mt-1 h-10 rounded-md border border-input bg-background px-3 text-sm"
                >
                  <option value="">—</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name || u.email}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant={form.dir === "credit" ? "default" : "outline"}
                  onClick={() => setForm({ ...form, dir: "credit" })}
                  className="gap-2"
                >
                  <Plus className="w-4 h-4" />
                  {t.admin.payments.credit}
                </Button>
                <Button
                  type="button"
                  variant={form.dir === "debit" ? "destructive" : "outline"}
                  onClick={() => setForm({ ...form, dir: "debit" })}
                  className="gap-2"
                >
                  <Minus className="w-4 h-4" />
                  {t.admin.payments.debit}
                </Button>
              </div>
              <div>
                <Label htmlFor="payment-f2">{t.admin.payments.amount}</Label>
                <Input
                  id="payment-f2"
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="payment-f3">{t.admin.payments.reason}</Label>
                <Input
                  id="payment-f3"
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                  className="mt-1"
                  placeholder={t.admin.payments.reason}
                />
              </div>
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">{t.admin.cancel}</Button>
              </DialogClose>
              <Button type="submit" disabled={busy}>
                {busy ? t.admin.payments.applying : t.admin.payments.apply}
              </Button>
            </DialogFooter>
          </DialogForm>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Badge({ children }) {
  return (
    <span className="inline-block text-xs font-medium px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground">
      {children}
    </span>
  );
}
