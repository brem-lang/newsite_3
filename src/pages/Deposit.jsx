import React, { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@/lib/AuthContext";
import { usePaymentMethods } from "@/lib/queries/config";
import {
  ArrowLeft, ArrowRight, Wallet as WalletIcon, CreditCard, Building2, Banknote,
  CheckCircle2, Clock, Loader2, ShieldCheck,
} from "lucide-react";
import { base44 } from "@/api/base44Client";
import { useI18n } from "@/lib/i18n";
import { useWallet } from "@/lib/useWallet";
import { useCurrency, formatMoney } from "@/lib/currency";
import {
  formatIn, formatRate, currencySymbol, quoteTopup, quickAmounts, useTopupRates, methodsFor,
  topupProblem, topupErrorText, newRequestId, needsProof,
} from "@/lib/topup";
import ProofUpload, { useProofUpload } from "@/components/wallet/ProofUpload";
import TopupQuote from "@/components/wallet/TopupQuote";
import CurrencyPicker from "@/components/wallet/CurrencyPicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const NO_METHODS = [];

function methodIcon(type) {
  if (type === "transfer") return Building2;
  if (type === "cod") return Banknote;
  return CreditCard;
}

/**
 * Standalone deposit flow: amount -> method -> review -> result.
 * Uses the existing `topup` server function (Stripe redirect for live
 * gateways, pending transaction for manual/transfer/cash methods).
 */
export default function Deposit() {
  const { t } = useI18n();
  const { symbol } = useCurrency();
  const rates = useTopupRates();
  const { user } = useAuth();
  const { balance, refresh } = useWallet(user?.id);
  const navigate = useNavigate();

  const [step, setStep] = useState(1);
  const [pickedCurrency, setPickedCurrency] = useState(null);
  // What the member pays, in the chosen currency (null = that currency's default).
  // The wallet is credited in USD.
  const [amountRaw, setAmount] = useState(null);
  // One id per deposit: retries / double clicks reuse it, "another deposit" gets a new one.
  const [requestId, setRequestId] = useState(newRequestId);
  // Cached for the session and shared with the wallet page.
  const { data: methods = NO_METHODS, isPending: methodsLoading } = usePaymentMethods();
  // Currencies members can use right now: enabled, rate set, at least one method.
  const currencies = useMemo(
    () => rates.usable.filter((r) => methodsFor(methods, r.currency).length > 0),
    [rates.usable, methods]
  );
  const rate = currencies.find((r) => r.currency === pickedCurrency) || currencies[0] || null;
  const currency = rate?.currency || null;
  const quick = quickAmounts(rate);
  const amount = amountRaw ?? quick[1] ?? quick[0] ?? "";
  const visibleMethods = useMemo(() => methodsFor(methods, currency), [methods, currency]);
  const [picked, setSelected] = useState(null);
  const selected = visibleMethods.some((m) => m.id === picked) ? picked : visibleMethods[0]?.id ?? null;
  const pickCurrency = (c) => { setPickedCurrency(c); setAmount(null); };
  const methodsReady = !methodsLoading && !rates.loading;
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null); // { status, amount (USD), paid_amount, paid_currency, reference_code }


  const selectedMethod = useMemo(
    () => visibleMethods.find((m) => m.id === selected) || null,
    [visibleMethods, selected]
  );
  const needsRef =
    selectedMethod && ["manual", "transfer", "cod"].includes(selectedMethod.type);
  const isLive = selectedMethod?.type === "live_gateway";
  // Manual methods need a screenshot of the payment; it uploads as soon as it's picked.
  const proof = useProofUpload("topupProofUploadUrl");
  const proofNeeded = needsProof(selectedMethod);
  const proofMissing = proofNeeded && !proof.ready;
  const numericAmount = Number(amount) || 0;
  const quote = quoteTopup(numericAmount, rate?.rate, rate?.fee);
  const problem = rates.loading ? null : topupProblem(numericAmount, rate, t);
  const Back = ArrowLeft;

  const submit = async () => {
    if (!user) { navigate({ to: "/login" }); return; }
    if (problem) { toast.error(problem); setStep(1); return; }
    if (!selectedMethod) { toast.error(t.wallet.chooseMethod); return; }
    if (proofMissing) { toast.error(t.proof.required); return; }
    setSubmitting(true);
    try {
      const res = await base44.functions.invoke("topup", {
        action: "init",
        paid_amount: numericAmount,
        currency,
        expected_rate: rate?.rate,
        request_id: requestId,
        payment_method_id: selected,
        reference,
        proof_path: proofNeeded ? proof.path : undefined,
        app_url: window.location.origin,
      });
      const data = res.data || {};
      if (data.error) {
        toast.error(topupErrorText(data.error, t));
        // The rate moved under the member: back to the preview with the new figures.
        if (data.error === "topup_rate_changed") setStep(1);
        // The upload can't be reused: ask for it again.
        if (data.error === "proof_already_used" || data.error === "proof_missing" || data.error === "proof_invalid") proof.clear();
        return;
      }
      if (data.status === "redirect" && data.url) { window.location.href = data.url; return; }
      setResult({
        status: data.status || "pending",
        amount: Number(data.amount ?? quote.usd),
        paid_amount: Number(data.paid_amount ?? numericAmount),
        paid_currency: data.paid_currency || currency,
        reference_code: data.reference_code || "",
      });
      setStep(4);
      refresh();
      if (data.status === "confirmed") toast.success(t.wallet.confirmedMsg);
      else toast.success(t.wallet.pendingMsg);
    } catch (e) {
      toast.error(e.message || "Error");
    } finally {
      setSubmitting(false);
    }
  };

  /* ---------------- result screen ---------------- */
  if (step === 4 && result) {
    const confirmed = result.status === "confirmed";
    return (
      <div className="mx-auto w-full max-w-md px-1 pb-8 pt-2">
       <div className="native-panel rounded-xl p-6 text-center">
          <span
            className={cn(
              "mx-auto grid h-16 w-16 place-items-center rounded-full",
              confirmed ? "bg-success/15 text-success" : "bg-warning/15 text-warning"
            )}
          >
            {confirmed ? <CheckCircle2 className="h-8 w-8" /> : <Clock className="h-8 w-8" />}
          </span>
          <h1 className="mt-4 font-heading text-xl font-bold">
            {confirmed ? t.deposit.doneTitle : t.deposit.pendingTitle}
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {confirmed ? t.deposit.doneBody : t.deposit.pendingBody}
          </p>
          <p className="mt-5 font-display text-3xl font-extrabold tabular-nums">
            {formatMoney(Number(result.amount))}
          </p>
          <p className="mt-1 text-xs text-muted-foreground tabular-nums">
            {formatIn(result.paid_amount, result.paid_currency)} · {selectedMethod?.name}
          </p>
          {result.reference_code ? (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {t.receipt.refCode}: <span className="font-mono font-semibold text-foreground">{result.reference_code}</span>
            </p>
          ) : null}

          <div className="mt-6 grid gap-2">
            <Button className="h-12 rounded-2xl" onClick={() => navigate({ to: "/wallet" })}>
              {t.deposit.viewWallet}
            </Button>
            <Button
              variant="outline"
              className="h-12 rounded-2xl"
              onClick={() => { setResult(null); setStep(1); setReference(""); proof.clear(); setRequestId(newRequestId()); }}
            >
              {t.deposit.another}
            </Button>
            <Link to="/home" className="mt-1 text-sm font-semibold text-primary">
              {t.deposit.backHome}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-md px-1 pb-10 pt-1">
      {/* header */}
      <div className="mb-4 flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="iconSm"
          onClick={() => (step === 1 ? navigate({ to: "/wallet" }) : setStep(step - 1))}
          className="tap-44"
          aria-label={t.common.back || "Back"}
        >
          <Back className="h-4 w-4" />
        </Button>
        <div className="min-w-0">
          <h1 className="truncate font-heading text-lg font-bold leading-tight">{t.deposit.title}</h1>
          <p className="truncate text-xs text-muted-foreground">
            {t.deposit.step} {step} / 3
          </p>
        </div>
         <div className="ms-auto rounded-lg border border-accent/20 bg-accent/10 px-3 py-2 text-end">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">{t.nav.balance}</p>
          <p className="text-sm font-bold tabular-nums">{formatMoney(Number(balance || 0))}</p>
        </div>
      </div>

      {/* progress */}
      <div className="mb-5 flex gap-1.5">
        {[1, 2, 3].map((s) => (
          <span
            key={s}
            className={cn("h-1.5 flex-1 rounded-full transition-colors", s <= step ? "bg-primary" : "bg-border")}
          />
        ))}
      </div>

      {/* step 1 — amount */}
      {step === 1 && (
        <div className="space-y-5">
          {methodsReady && !rate ? (
            <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              {t.topup.rateNotSet}
            </div>
          ) : null}
          {rate ? (
           <div className="native-panel rounded-xl p-5">
            <CurrencyPicker currencies={currencies} value={currency} onChange={pickCurrency} label={t.topup.payIn} className="mb-4" />
            <p className="text-sm font-semibold">{t.topup.amountLabel.replace("{currency}", currency)}</p>
            <div className="mt-3 flex items-center gap-2 rounded-2xl bg-secondary/50 px-4 py-3">
              <span className="font-display text-2xl font-extrabold text-muted-foreground">{currencySymbol(currency)}</span>
              <Input
                type="number"
                min={rate.min || 1}
                max={rate.max || undefined}
                step="0.01"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="h-12 border-0 bg-transparent px-0 font-display text-3xl font-extrabold tabular-nums shadow-none focus-visible:ring-0"
              />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2">
              {quick.map((v) => (
                <Button
                  key={v}
                  type="button"
                  variant={Number(amount) === v ? "gold" : "outline"}
                  onClick={() => setAmount(v)}
                  className={cn(
                    "tap-44 px-2 text-sm tabular-nums"
                  )}
                >
                  {currencySymbol(currency)}{v.toLocaleString("en-US")}
                </Button>
              ))}
            </div>
            <TopupQuote amount={numericAmount} rate={rate} className="mt-4" />
            {problem ? <p className="mt-2 text-xs font-medium text-destructive">{problem}</p> : null}
          </div>
          ) : null}
          <Button
            className="h-13 w-full rounded-2xl py-4 text-base font-bold"
            disabled={!rate || !!problem}
            onClick={() => setStep(2)}
          >
            {t.deposit.continue}
          </Button>
        </div>
      )}

      {/* step 2 — method */}
      {step === 2 && (
        <div className="space-y-5">
          {/* The route loader waits for the methods; never "none" while pending. */}
          {methodsLoading ? null : visibleMethods.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              {t.wallet.noMethods}
            </div>
          ) : (
            <div className="space-y-2">
              {visibleMethods.map((m) => {
                const Icon = methodIcon(m.type);
                const active = selected === m.id;
                return (
                  <Button
                    key={m.id}
                    type="button"
                    variant="outline"
                    onClick={() => setSelected(m.id)}
                    className={cn(
                      "h-auto w-full justify-start gap-3 p-4 text-start whitespace-normal",
                      active && "border-primary bg-primary/10 text-foreground shadow-[0_0_18px_hsl(var(--primary)/0.08)]"
                    )}
                  >
                    <span
                      className={cn(
                        "grid h-11 w-11 shrink-0 place-items-center rounded-2xl",
                        active ? "bg-primary text-primary-foreground" : "bg-secondary/70 text-foreground"
                      )}
                    >
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{m.name}</span>
                      {m.instructions ? (
                        <span className="mt-0.5 line-clamp-2 block text-[11px] text-muted-foreground">
                          {m.instructions}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "grid h-5 w-5 shrink-0 place-items-center rounded-full border",
                        active ? "border-primary bg-primary text-primary-foreground" : "border-border"
                      )}
                    >
                      {active ? <CheckCircle2 className="h-4 w-4" /> : null}
                    </span>
                  </Button>
                );
              })}
            </div>
          )}

          {needsRef && (
            <div className="rounded-2xl border border-border bg-card p-4">
              <p className="text-sm font-semibold">{t.wallet.reference}</p>
              <Input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder={t.wallet.referenceHint}
                className="mt-2 h-12 rounded-xl"
              />
            </div>
          )}

          <Button
            className="h-13 w-full rounded-2xl py-4 text-base font-bold"
            disabled={!selectedMethod}
            onClick={() => setStep(3)}
          >
            {t.deposit.continue}
          </Button>
        </div>
      )}

      {/* step 3 — review */}
      {step === 3 && (
        <div className="space-y-5">
           <div className="native-panel rounded-xl p-5">
            <p className="text-sm font-semibold">{t.deposit.reviewTitle}</p>
            <div className="mt-4 space-y-3 text-sm">
              <Row label={t.topup.youPay} value={formatIn(quote.paid, currency)} strong />
              {quote.fee > 0 ? <Row label={t.topup.fee} value={`− ${formatIn(quote.fee, currency)}`} /> : null}
              <Row label={t.topup.rate} value={formatRate(quote.rate, currency)} />
              <Row label={t.topup.youGet} value={formatMoney(quote.usd)} strong />
              <Row label={t.wallet.chooseMethod} value={selectedMethod?.name || "—"} />
              {reference ? <Row label={t.wallet.reference} value={reference} /> : null}
              <Row label={t.nav.balance} value={formatMoney(Number(balance || 0))} />
              <div className="h-px bg-border" />
              <Row
                label={t.deposit.newBalance}
                value={formatMoney((Number(balance || 0) + quote.usd))}
                strong
              />
            </div>
            {selectedMethod?.instructions ? (
              <div className="mt-4 whitespace-pre-line rounded-2xl bg-secondary/50 p-4 text-[12px] leading-relaxed text-muted-foreground">
                {selectedMethod.instructions}
              </div>
            ) : null}
            {proofNeeded ? (
              <>
                <p className="mt-4 text-[12px] text-muted-foreground">{t.proof.payThenUpload}</p>
                <ProofUpload proof={proof} className="mt-2" id="deposit-proof" />
              </>
            ) : null}
          </div>

          <p className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5" /> {t.deposit.secure}
          </p>

          <Button
            className="h-13 w-full rounded-2xl py-4 text-base font-bold"
            disabled={submitting || !!problem || proof.busy || proofMissing}
            onClick={submit}
          >
            {submitting ? (
              <span className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                {isLive ? t.wallet.redirecting : t.wallet.topping}
              </span>
            ) : (
              <span className="flex items-center gap-2">
                <WalletIcon className="h-4 w-4" />
                {t.deposit.confirmPay} {formatIn(quote.paid, currency)}
              </span>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}

function Row({ label, value, strong }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", strong ? "text-base font-extrabold" : "font-semibold")}>{value}</span>
    </div>
  );
}
