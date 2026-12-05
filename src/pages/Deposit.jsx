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
import { useCurrency } from "@/lib/currency";
import {
  PHP_SYMBOL, PHP_QUICK_AMOUNTS, formatPhp, formatRate, quoteTopup, useTopupConfig,
  topupProblem, topupErrorText, newRequestId,
} from "@/lib/topup";
import TopupQuote from "@/components/wallet/TopupQuote";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

const QUICK = PHP_QUICK_AMOUNTS;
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
  const cfg = useTopupConfig();
  const { user } = useAuth();
  const { balance, refresh } = useWallet(user?.id);
  const navigate = useNavigate();

  const [step, setStep] = useState(1);
  // What the member pays, in PHP. The wallet is credited in USD.
  const [amount, setAmount] = useState(1000);
  // One id per deposit: retries / double clicks reuse it, "another deposit" gets a new one.
  const [requestId, setRequestId] = useState(newRequestId);
  // Cached for the session and shared with the wallet page.
  const { data: methods = NO_METHODS, isPending: methodsLoading } = usePaymentMethods();
  const [picked, setSelected] = useState(null);
  const selected = picked ?? methods[0]?.id ?? null;
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null); // { status, amount (USD), paid_amount (PHP), reference_code }


  const selectedMethod = useMemo(
    () => methods.find((m) => m.id === selected) || null,
    [methods, selected]
  );
  const needsRef =
    selectedMethod && ["manual", "transfer", "cod"].includes(selectedMethod.type);
  const isLive = selectedMethod?.type === "live_gateway";
  const numericAmount = Number(amount) || 0;
  const quote = quoteTopup(numericAmount, cfg.rate, cfg.fee);
  const problem = cfg.loading ? null : topupProblem(numericAmount, cfg, t);
  const Back = ArrowLeft;

  const submit = async () => {
    if (!user) { navigate({ to: "/login" }); return; }
    if (problem) { toast.error(problem); setStep(1); return; }
    if (!selectedMethod) { toast.error(t.wallet.chooseMethod); return; }
    setSubmitting(true);
    try {
      const res = await base44.functions.invoke("topup", {
        action: "init",
        php_amount: numericAmount,
        expected_rate: cfg.rate,
        request_id: requestId,
        payment_method_id: selected,
        reference,
        app_url: window.location.origin,
      });
      const data = res.data || {};
      if (data.error) {
        toast.error(topupErrorText(data.error, t));
        // The rate moved under the member: back to the preview with the new figures.
        if (data.error === "topup_rate_changed") setStep(1);
        return;
      }
      if (data.status === "redirect" && data.url) { window.location.href = data.url; return; }
      setResult({
        status: data.status || "pending",
        amount: Number(data.amount ?? quote.usd),
        paid_amount: Number(data.paid_amount ?? numericAmount),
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
            {symbol}{Number(result.amount).toFixed(2)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground tabular-nums">
            {formatPhp(result.paid_amount)} · {selectedMethod?.name}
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
              onClick={() => { setResult(null); setStep(1); setReference(""); setRequestId(newRequestId()); }}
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
          <p className="text-sm font-bold tabular-nums">{symbol}{Number(balance || 0).toFixed(2)}</p>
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
           <div className="native-panel rounded-xl p-5">
            <p className="text-sm font-semibold">{t.topup.amountLabel}</p>
            <div className="mt-3 flex items-center gap-2 rounded-2xl bg-secondary/50 px-4 py-3">
              <span className="font-display text-2xl font-extrabold text-muted-foreground">{PHP_SYMBOL}</span>
              <Input
                type="number"
                min={cfg.min || 1}
                max={cfg.max || undefined}
                step="0.01"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="h-12 border-0 bg-transparent px-0 font-display text-3xl font-extrabold tabular-nums shadow-none focus-visible:ring-0"
              />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2">
              {QUICK.map((v) => (
                <Button
                  key={v}
                  type="button"
                  variant={Number(amount) === v ? "gold" : "outline"}
                  onClick={() => setAmount(v)}
                  className={cn(
                    "tap-44 px-2 text-sm tabular-nums"
                  )}
                >
                  {PHP_SYMBOL}{v.toLocaleString("en-US")}
                </Button>
              ))}
            </div>
            <TopupQuote php={numericAmount} cfg={cfg} className="mt-4" />
            {problem && cfg.rate ? <p className="mt-2 text-xs font-medium text-destructive">{problem}</p> : null}
          </div>
          <Button
            className="h-13 w-full rounded-2xl py-4 text-base font-bold"
            disabled={cfg.loading || !!problem}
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
          {methodsLoading ? null : methods.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              {t.wallet.noMethods}
            </div>
          ) : (
            <div className="space-y-2">
              {methods.map((m) => {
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
              <Row label={t.topup.youPay} value={formatPhp(quote.php)} strong />
              {quote.fee > 0 ? <Row label={t.topup.fee} value={`− ${formatPhp(quote.fee)}`} /> : null}
              <Row label={t.topup.rate} value={formatRate(quote.rate)} />
              <Row label={t.topup.youGet} value={`${symbol}${quote.usd.toFixed(2)}`} strong />
              <Row label={t.wallet.chooseMethod} value={selectedMethod?.name || "—"} />
              {reference ? <Row label={t.wallet.reference} value={reference} /> : null}
              <Row label={t.nav.balance} value={`${symbol}${Number(balance || 0).toFixed(2)}`} />
              <div className="h-px bg-border" />
              <Row
                label={t.deposit.newBalance}
                value={`${symbol}${(Number(balance || 0) + quote.usd).toFixed(2)}`}
                strong
              />
            </div>
            {selectedMethod?.instructions ? (
              <div className="mt-4 whitespace-pre-line rounded-2xl bg-secondary/50 p-4 text-[12px] leading-relaxed text-muted-foreground">
                {selectedMethod.instructions}
              </div>
            ) : null}
          </div>

          <p className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5" /> {t.deposit.secure}
          </p>

          <Button
            className="h-13 w-full rounded-2xl py-4 text-base font-bold"
            disabled={submitting || !!problem}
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
                {t.deposit.confirmPay} {formatPhp(quote.php)}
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
