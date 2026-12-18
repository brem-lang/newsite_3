import { useMemo } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { configKeys } from "@/lib/queries/keys";
import { useConfigRealtime } from "@/lib/queries/config";
import { isProofError, proofErrorText } from "@/lib/proofImage";

// Members pay in another currency (PHP via GCash/bank, …); the wallet is
// credited in USD at the admin-set rate saved on each request.

// Rates are stored with 6 decimals (e.g. 58.25 PHP or 0.921500 EUR per $1).
const RATE_UNITS = 1_000_000;

// Admin-set signs (topup_rates.symbol), filled in whenever the rates load.
// Codes without one fall back to the browser's symbol, then to the code.
const SYMBOLS = new Map();

function intlSymbol(currency) {
  try {
    const parts = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
    }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value || null;
  } catch {
    return null;
  }
}

/** The sign for a currency: admin-set, else the browser's (₱, €), else the code. */
export function currencySymbol(currency) {
  if (!currency) return "";
  return SYMBOLS.get(currency) || intlSymbol(currency) || currency;
}

function withSymbol(currency, digitsText) {
  const sign = currencySymbol(currency);
  // Letter codes read better with a space: "AED 100.00", but "₱100.00".
  return /^[A-Za-z]+$/.test(sign) ? `${sign} ${digitsText}` : `${sign}${digitsText}`;
}

const digits = (n, min = 2, max = 2) =>
  Number(n || 0).toLocaleString("en-US", {
    minimumFractionDigits: min,
    maximumFractionDigits: max,
  });

/** "₱1,234.00", "€12.50", "AED 100.00" */
export function formatIn(n, currency) {
  const value = Number(n || 0);
  const text = withSymbol(currency, digits(Math.abs(value)));
  return value < 0 ? `−${text}` : text;
}

/** "₱58.25 = $1.00" */
export function formatRate(rate, currency) {
  const n = Number(rate || 0);
  const places = Math.min(6, Math.max(2, (String(n).split(".")[1] || "").length));
  return `${withSymbol(currency, digits(n, places, places))} = $1.00`;
}

/**
 * USD credit for a payment in another currency. Same integer maths as
 * quoteTopup() in supabase/functions/api/handlers.ts - keep the two identical:
 * flat fee first, then convert, rounded DOWN to the cent.
 */
export function quoteTopup(paid, rate, fee = 0) {
  const paidCents = Math.round(Number(paid || 0) * 100);
  const feeCents = Math.round(Number(fee || 0) * 100);
  const rateUnits = Math.round(Number(rate || 0) * RATE_UNITS);
  const netCents = paidCents - feeCents;
  const usdCents =
    netCents > 0 && rateUnits > 0
      ? Number((BigInt(netCents) * BigInt(RATE_UNITS)) / BigInt(rateUnits))
      : 0;
  return {
    paid: paidCents / 100,
    fee: feeCents / 100,
    rate: rateUnits / RATE_UNITS,
    usd: usdCents / 100,
    usdCents,
  };
}

/** A cached row from topup_rates, normalised. */
export function normaliseRate(r) {
  const rate = Number(r?.rate_per_usd);
  return {
    id: r?.id,
    currency: r?.currency,
    name: r?.name || "",
    symbol: r?.symbol || "",
    rate: Number.isFinite(rate) && rate > 0 ? rate : null,
    fee: Number(r?.fee || 0),
    min: Number(r?.min_amount || 0),
    max: Number(r?.max_amount || 0),
    enabled: !!r?.enabled,
    sortOrder: Number(r?.sort_order || 0),
    updatedAt: r?.updated_date || null,
  };
}

export const topupRatesQuery = () =>
  queryOptions({
    queryKey: configKeys.topupRates(),
    queryFn: async () => (await base44.entities.TopupRate.list("sort_order", 50)) || [],
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
  });

/**
 * Every top-up currency (realtime). `usable` = enabled with a rate set.
 * `byCurrency` looks one up by code.
 */
export function useTopupRates() {
  const { data: rows, isPending } = useQuery(topupRatesQuery());
  useConfigRealtime(base44.entities.TopupRate, configKeys.topupRates());
  return useMemo(() => {
    const all = (rows || [])
      .map(normaliseRate)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.currency.localeCompare(b.currency));
    for (const r of all) {
      if (r.symbol) SYMBOLS.set(r.currency, r.symbol);
      else SYMBOLS.delete(r.currency);
    }
    return {
      loading: isPending,
      all,
      usable: all.filter((r) => r.enabled && r.rate),
      byCurrency: Object.fromEntries(all.map((r) => [r.currency, r])),
    };
  }, [rows, isPending]);
}

/** Payment methods members can top up with in this currency. */
/** Every top-up except a USD card checkout is approved by staff and needs a payment screenshot. */
export const needsProof = (m) =>
  !!m && !(m.type === "live_gateway" && m.provider === "stripe" && !m.currency);

export const methodsFor = (methods, currency) =>
  (methods || []).filter((m) => (m.currency || null) === currency);

/** Quick-pick amounts scaled to a currency's minimum (and capped at its max). */
export function quickAmounts(rate, count = 6) {
  if (!rate?.min) return [];
  const steps = [1, 2, 5, 10, 20, 50];
  const out = steps.map((s) => niceRound(rate.min * s)).filter((v) => !rate.max || v <= rate.max);
  return [...new Set(out)].slice(0, count);
}
function niceRound(v) {
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(v)) - 1);
  return Math.ceil(v / mag) * mag;
}

/** Why an amount can't be submitted yet, or null when it can. */
export function topupProblem(amount, rate, t) {
  const tu = t.topup;
  if (!rate?.rate || !rate.enabled) return tu.rateNotSet;
  const n = Number(amount);
  // At most 2 decimals (same tolerance as the server: 1000.1 * 100 isn't exact in floats).
  const twoDecimals = Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
  if (!Number.isFinite(n) || n <= 0 || !twoDecimals) return tu.invalidAmount;
  if (rate.min && n < rate.min)
    return tu.belowMin.replace("{min}", formatIn(rate.min, rate.currency));
  if (rate.max && n > rate.max)
    return tu.aboveMax.replace("{max}", formatIn(rate.max, rate.currency));
  if (quoteTopup(n, rate.rate, rate.fee).usdCents <= 0) return tu.belowFee;
  return null;
}

/** Readable message for a `topup` server error code. */
export function topupErrorText(code, t) {
  const tu = t.topup;
  const [key, arg, cur] = String(code || "").split(":");
  switch (key) {
    case "topup_rate_not_set":
      return tu.rateNotSet;
    case "topup_rate_changed":
      return tu.rateChanged;
    case "amount_below_min":
      return tu.belowMin.replace("{min}", formatIn(arg, cur || "PHP"));
    case "amount_above_max":
      return tu.aboveMax.replace("{max}", formatIn(arg, cur || "PHP"));
    case "amount_below_fee":
      return tu.belowFee;
    case "invalid_amount":
      return tu.invalidAmount;
    case "method_unavailable":
    case "currency_mismatch":
      return tu.methodUnavailable;
    case "staff_cannot_participate":
      return t.auction.errStaff;
    case "method_required":
      return t.wallet.chooseMethod;
    default:
      if (isProofError(code)) return proofErrorText(code, t);
      return code || tu.failed;
  }
}

/** A fresh id per submission, so a double click can't create two requests. */
export const newRequestId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
