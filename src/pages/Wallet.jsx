import React, { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/AuthContext";
import { useRefundRequests } from "@/lib/queries/wallet";
import { usePaymentMethods } from "@/lib/queries/config";
import { Wallet as WalletIcon, Plus, ArrowUpCircle, Ticket, CreditCard, Clock, CheckCircle2, XCircle, Loader2, Trophy, Receipt, RotateCcw } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { formatDateTime } from "@/lib/format";
import { useWallet } from "@/lib/useWallet";
import { useCurrency, formatMoney } from "@/lib/currency";
import {
  formatIn, currencySymbol, quickAmounts as quickFor, useTopupRates, methodsFor, topupProblem, topupErrorText, newRequestId, needsProof,
} from "@/lib/topup";
import ProofUpload, { useProofUpload } from "@/components/wallet/ProofUpload";
import TopupQuote from "@/components/wallet/TopupQuote";
import CurrencyPicker from "@/components/wallet/CurrencyPicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import RefundRequestDialog from "@/components/wallet/RefundRequestDialog";
import RefundRequestsList from "@/components/wallet/RefundRequestsList";
import BidSpendSummary from "@/components/wallet/BidSpendSummary";
import ReceiptModal from "@/components/wallet/ReceiptModal";
import MobileWallet from "@/components/wallet/MobileWallet";
import { useIsMobileView } from "@/lib/useIsMobileView";

const route = getRouteApi("/_app/wallet");
const EMPTY = [];

export default function Wallet() {
  const { t } = useI18n();
  const { symbol } = useCurrency();
  const rates = useTopupRates();
  const { user } = useAuth();
  const { balance, transactions, loading, refresh } = useWallet(user?.id, true);
  const isMobile = useIsMobileView();
  const { session_id: sessionId, method_id: methodId } = route.useSearch();
  const navigate = useNavigate();
  // What the member pays, in the chosen method's currency (null = that
  // currency's default); the wallet is credited in USD at the saved rate.
  const [amountRaw, setAmount] = useState(null);
  const [requestId, setRequestId] = useState(newRequestId);
  const { data: allMethods = EMPTY, isPending: methodsLoading } = usePaymentMethods();
  // Currencies open for top-ups (enabled, rate set) that have a method.
  const currencies = useMemo(
    () => rates.usable.filter((r) => methodsFor(allMethods, r.currency).length > 0),
    [rates.usable, allMethods]
  );
  const [pickedCurrency, setPickedCurrency] = useState(null);
  const rate = currencies.find((r) => r.currency === pickedCurrency) || currencies[0] || null;
  // Only the chosen currency's methods.
  const methods = useMemo(() => methodsFor(allMethods, rate?.currency), [allMethods, rate?.currency]);
  const [picked, setSelected] = useState(null);
  // Default to the first method until the user picks one.
  const selected = methods.some((m) => m.id === picked) ? picked : methods[0]?.id ?? null;
  const pickMethod = setSelected;
  const pickCurrency = (c) => { setPickedCurrency(c); setAmount(null); };
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refundTxn, setRefundTxn] = useState(null);
  const [receiptTxn, setReceiptTxn] = useState(null);
  const { data: refundReqs = EMPTY, refetch: refetchRefunds } = useRefundRequests(user?.id);

  const quickAmounts = quickFor(rate, 4);
  const amount = amountRaw ?? quickAmounts[1] ?? quickAmounts[0] ?? "";
  const problem = rates.loading ? null : topupProblem(amount, rate, t);

  // Handle return from a Stripe checkout redirect.
  useEffect(() => {
    if (!sessionId || !methodId || confirming) return;
    setConfirming(true);
    (async () => {
      try {
        const res = await base44.functions.invoke("topup", { action: "confirm", session_id: sessionId, method_id: methodId });
        if (res.data?.status === "confirmed") {
          toast.success(t.wallet.confirmedMsg);
          refresh();
        } else if (res.data?.status === "unpaid") {
          toast.error(t.wallet.failed || "Payment not completed");
        } else if (res.data?.error) {
          toast.error(res.data.error);
        }
      } catch (e) {
        toast.error(e.message || "Error");
      } finally {
        setConfirming(false);
        navigate({ to: "/wallet", search: {}, replace: true });
      }
    })();
  }, [sessionId, methodId, t.wallet.confirmedMsg, t.wallet.failed]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshRefunds = () => { refetchRefunds(); };
  const requestedIds = refundReqs.filter((r) => r.status === "pending").map((r) => r.original_transaction_id);

  // Entry fees can only be refunded once the auction is no longer live, and not
  // after the round was already refunded (e.g. the automatic no-winner refund).
  // The server checks both again; this just hides a button that would fail.
  const feeAuctionIds = useMemo(
    () => [...new Set((transactions || []).filter((x) => x.type === "subscription" && x.auction_id).map((x) => x.auction_id))].sort(),
    [transactions]
  );
  const { data: feeAuctions = EMPTY } = useQuery({
    queryKey: ["walletFeeAuctions", feeAuctionIds],
    queryFn: () => base44.entities.Auction.filterFields("id,status,round,winner_id", { id: feeAuctionIds }),
    enabled: feeAuctionIds.length > 0,
    staleTime: 30_000,
  });
  const canRequestRefund = (txn) => {
    if (txn.status !== "confirmed" || requestedIds.includes(txn.id)) return false;
    if (txn.type === "winning_bid") return true;
    if (txn.type !== "subscription") return false;
    if (!txn.auction_id) return true;
    const a = feeAuctions.find((x) => x.id === txn.auction_id);
    if (!a || a.status === "live") return false;
    const round = txn.auction_round ?? 1;
    // A round with a winner keeps its entry fees (the server refuses too,
    // including for earlier rounds of a relaunched auction).
    if (a.winner_id && ["ended", "archived"].includes(a.status) && Number(a.round ?? 1) === Number(round)) return false;
    return !(transactions || []).some(
      (x) => x.type === "refund" && x.status === "confirmed" && x.auction_id === txn.auction_id && (x.auction_round ?? 1) === round
    );
  };

  // Lock page scroll while the no-scroll mobile wallet console is shown.
  useEffect(() => {
    if (!isMobile) return;
    const html = document.documentElement;
    const body = document.body;
    const prevH = html.style.overflow;
    const prevB = body.style.overflow;
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    return () => {
      html.style.overflow = prevH;
      body.style.overflow = prevB;
    };
  }, [isMobile]);

  const selectedMethod = methods.find((m) => m.id === selected);
  const isLive = selectedMethod?.type === "live_gateway";
  const needsRef = selectedMethod?.type === "manual" || selectedMethod?.type === "transfer" || selectedMethod?.type === "cod";
  const proof = useProofUpload("topupProofUploadUrl");
  const proofNeeded = needsProof(selectedMethod);
  const proofMissing = proofNeeded && !proof.ready;

  const handleTopUp = async () => {
    if (!user) return;
    if (problem) { toast.error(problem); return; }
    if (!selectedMethod) { toast.error(t.wallet.chooseMethod); return; }
    if (proofMissing) { toast.error(t.proof.required); return; }
    setSubmitting(true);
    try {
      const res = await base44.functions.invoke("topup", {
        action: "init",
        paid_amount: Number(amount),
        currency: rate?.currency,
        expected_rate: rate?.rate,
        request_id: requestId,
        payment_method_id: selected,
        reference,
        proof_path: proofNeeded ? proof.path : undefined,
        app_url: window.location.origin
      });
      const data = res.data || {};
      if (data.error) {
        toast.error(topupErrorText(data.error, t));
        if (data.error === "proof_already_used" || data.error === "proof_missing" || data.error === "proof_invalid") proof.clear();
        return;
      }
      if (data.status === "redirect" && data.url) {
        window.location.href = data.url;
        return;
      }
      if (data.status === "pending") {
        toast.success(t.wallet.pendingMsg);
        setReference("");
        proof.clear();
        setRequestId(newRequestId());
      } else if (data.status === "confirmed") {
        toast.success(t.wallet.confirmedMsg);
      }
      refresh();
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setSubmitting(false);
    }
  };

  if (isMobile) {
    return (
      <>
        {confirming && (
          <div className="fixed top-16 inset-x-0 z-50 px-4 py-3 bg-accent text-accent-foreground text-sm flex items-center gap-2 shadow-md">
            <Loader2 className="w-4 h-4 animate-spin" /> {t.wallet.confirming}
          </div>
        )}
        <MobileWallet
          user={user}
          balance={balance}
          transactions={transactions}
          loading={loading}
          methods={methods}
          methodsLoading={methodsLoading}
          selected={selected}
          setSelected={pickMethod}
          currencies={currencies}
          currency={rate?.currency}
          onCurrency={pickCurrency}
          amount={amount}
          setAmount={setAmount}
          quickAmounts={quickAmounts}
          topupRate={rate}
          topupProblem={problem}
          reference={reference}
          setReference={setReference}
          proof={proofNeeded ? proof : null}
          proofMissing={proofMissing}
          onTopUp={handleTopUp}
          submitting={submitting}
          onReceipt={setReceiptTxn}
          onRefund={setRefundTxn}
          requestedIds={requestedIds}
          canRequestRefund={canRequestRefund}
          onRefresh={refresh}
        />
        <RefundRequestDialog transaction={refundTxn} open={!!refundTxn} onOpenChange={(o) => !o && setRefundTxn(null)} onSubmitted={refreshRefunds} />
        <ReceiptModal transaction={receiptTxn} open={!!receiptTxn} onOpenChange={(o) => !o && setReceiptTxn(null)} />
      </>
    );
  }

  return (
    <div className="space-y-6">
      {/* Title on the left, balance + deposit as one compact bar on the right. */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <h1 className="font-heading text-3xl font-bold tracking-tight">{t.wallet.title}</h1>
          <p className="text-muted-foreground text-sm">{t.wallet.subtitle}</p>
        </div>

        <div className="native-panel flex items-center gap-4 rounded-xl border-primary/30 py-3 pl-4 pr-3 text-foreground">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <WalletIcon className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t.wallet.balance}</p>
            {/* The route loader waits for the balance; nothing (not 0.00) until it's in. */}
            <p className="font-heading text-2xl font-bold leading-tight text-primary tabular-nums" dir="ltr">
              {loading ? " " : formatMoney(balance)}
            </p>
          </div>
          <Link
            to="/deposit"
            className="cyan-button ml-2 inline-flex h-10 items-center gap-2 rounded-lg px-4 text-sm font-bold transition-transform active:scale-95"
          >
            <Plus className="h-4 w-4" />
            {t.deposit.title}
          </Link>
        </div>
      </div>

      {confirming && (
        <div className="rounded-2xl border border-border bg-card p-4 flex items-center gap-3 text-sm text-muted-foreground">
          <Loader2 className="w-5 h-5 animate-spin" /> {t.wallet.confirming}
        </div>
      )}

      {/* Wide screens: top-up and spending on the left, history on the right. */}
      <div className="grid items-start gap-6 lg:grid-cols-2 lg:items-stretch">
      <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
        <div className="flex items-center gap-2 font-medium">
          <Plus className="w-4 h-4" />
          {t.wallet.topUp}
        </div>

        {methodsLoading ? null : methods.length === 0 ? (
          <div className="rounded-xl bg-muted/40 border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            {t.wallet.noMethods}
          </div>
        ) : (
          <>
            <CurrencyPicker currencies={currencies} value={rate?.currency} onChange={pickCurrency} label={t.topup.payIn} size="sm" />
            <p className="text-sm text-muted-foreground">{t.wallet.chooseMethod}</p>
            <div className="flex flex-wrap gap-2">
              {methods.map((m) => {
                const active = selected === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => pickMethod(m.id)}
                    className={cn(
                      "flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-medium transition-all",
                      active ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-border bg-background hover:bg-secondary/60"
                    )}
                  >
                    <CreditCard className="w-4 h-4" />
                    {m.name}
                  </button>
                );
              })}
            </div>

            {selectedMethod?.instructions && (
              <div className="rounded-xl bg-muted/30 border border-border p-4 text-sm text-muted-foreground whitespace-pre-line">
                {selectedMethod.instructions}
              </div>
            )}

            <div>
              <p className="text-sm text-muted-foreground mb-2">{t.wallet.quickAmounts}</p>
              <div className="flex flex-wrap gap-2">
                {quickAmounts.map((amt) => (
                  <Button key={amt} variant={Number(amount) === amt ? "default" : "outline"} onClick={() => setAmount(amt)} className="px-5">
                    {currencySymbol(rate?.currency)}{amt.toLocaleString("en-US")}
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex gap-3">
              <div className="relative flex-1">
                <span className="absolute top-1/2 -translate-y-1/2 start-3 text-sm font-bold text-muted-foreground">{currencySymbol(rate?.currency)}</span>
                <Input type="number" min={rate?.min || 1} max={rate?.max || undefined} step="0.01" aria-label={t.topup.amountLabel.replace("{currency}", rate?.currency || "")} value={amount} onChange={(e) => setAmount(e.target.value)} className="h-11 ps-8" />
              </div>
              <Button onClick={handleTopUp} disabled={submitting || !rate || !!problem || proof.busy || proofMissing} className="px-6">
                {submitting ? (isLive ? t.wallet.redirecting : t.wallet.topping) : t.wallet.confirm}
              </Button>
            </div>

            {problem && rate ? <p className="-mt-2 text-xs font-medium text-destructive">{problem}</p> : null}
            <TopupQuote amount={amount} rate={rate} />

            {needsRef && (
              <div>
                <p className="text-sm text-muted-foreground mb-2">{t.wallet.reference}</p>
                <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t.wallet.referenceHint} className="h-11" />
              </div>
            )}
            {proofNeeded ? <ProofUpload proof={proof} id="wallet-proof" hint={t.proof.payThenUpload} /> : null}
          </>
        )}
      </div>

      <BidSpendSummary transactions={transactions} />
      </div>

      {/*
        History card. On wide screens it is pinned to the cell (absolute inset-0),
        so the left column alone sets the row height and the list scrolls inside.
        Stacked on smaller screens, it has its own fixed height.
      */}
      <div className="relative lg:min-h-[24rem]">
      <section className="flex h-[30rem] max-h-[70vh] flex-col overflow-hidden rounded-2xl border border-border bg-card lg:absolute lg:inset-0 lg:h-auto lg:max-h-none">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h2 className="font-heading text-lg font-semibold">{t.wallet.history}</h2>
          {!loading && transactions.length > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground tabular-nums">{transactions.length}</span>
          )}
        </div>
        {loading ? null : transactions.length === 0 ? (
          <div className="grid flex-1 place-items-center p-8 text-center text-sm text-muted-foreground">{t.wallet.noHistory}</div>
        ) : (
          <div
            className="min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain"
            tabIndex={0}
            role="region"
            aria-label={t.wallet.history}
          >
            {transactions.map((txn) => {
              const isTopup = txn.type === "topup";
              const positive = (txn.amount || 0) >= 0;
              return (
                <div key={txn.id} className="flex items-center justify-between gap-3 p-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={cn("w-9 h-9 rounded-full grid place-items-center shrink-0", isTopup ? "bg-success/10 text-success" : txn.type === "winning_bid" ? "bg-primary/10 text-primary" : txn.type === "refund" ? "bg-accent/10 text-accent" : "bg-warning/10 text-warning")}>
                      {isTopup ? <ArrowUpCircle className="w-5 h-5" /> : txn.type === "winning_bid" ? <Trophy className="w-5 h-5" /> : txn.type === "refund" ? <RotateCcw className="w-5 h-5" /> : <Ticket className="w-5 h-5" />}
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium text-sm flex items-center gap-2">
                        {({
                          topup: t.wallet.typeTopup,
                          winning_bid: t.wallet.typeWinning || t.auction.winner,
                          winner_payment: t.wallet.typeWinnerPayment || t.wallet.typeWinning,
                          refund: t.wallet.typeRefund,
                          subscription: t.wallet.typeSubscription,
                          bid_fee: t.wallet.typeBidFee || "Number fee",
                          bid_credits: t.wallet.typeExtraNumber || "Extra number",
                          adjustment: t.wallet.typeAdjustment || t.wallet.typeTopup,
                        })[txn.type] || t.wallet.typeSubscription}
                        <StatusTag status={txn.status} t={t} />
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(txn.created_date)}
                        {txn.paid_currency && txn.paid_currency !== "USD" ? ` · ${formatIn(txn.paid_amount, txn.paid_currency)}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="flex items-center gap-1.5">
                      {canRequestRefund(txn) && (
                        <Button size="sm" variant="outline" onClick={() => setRefundTxn(txn)} className="gap-1.5 px-2 sm:px-3"><RotateCcw className="w-3.5 h-3.5" /><span className="hidden sm:inline">{t.refund.request}</span></Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setReceiptTxn(txn)} className="gap-1.5 px-2 sm:px-3"><Receipt className="w-3.5 h-3.5" /><span className="hidden sm:inline">{t.receipt.title}</span></Button>
                    </div>
                    <p className={cn("font-semibold", positive ? "text-success" : "text-foreground")}>
                      {positive ? "+" : ""}{formatMoney(Math.abs(txn.amount || 0))}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      </div>
      </div>

      <RefundRequestsList userId={user?.id} />

      <RefundRequestDialog transaction={refundTxn} open={!!refundTxn} onOpenChange={(o) => !o && setRefundTxn(null)} onSubmitted={refreshRefunds} />
      <ReceiptModal transaction={receiptTxn} open={!!receiptTxn} onOpenChange={(o) => !o && setReceiptTxn(null)} />
    </div>
  );
}

function StatusTag({ status, t }) {
  if (status === "confirmed") return <span className="inline-flex items-center gap-1 text-success text-[10px] font-semibold"><CheckCircle2 className="w-3 h-3" />{t.wallet.confirmed}</span>;
  if (status === "pending") return <span className="inline-flex items-center gap-1 text-warning text-[10px] font-semibold"><Clock className="w-3 h-3" />{t.wallet.pending}</span>;
  if (status === "failed") return <span className="inline-flex items-center gap-1 text-destructive text-[10px] font-semibold"><XCircle className="w-3 h-3" />{t.wallet.failed}</span>;
  return null;
}

