import { useMemo } from "react";
import { useSiteSettings, pickGlobalSettings } from "@/lib/queries/config";

// Members pay in PHP (GCash, bank transfer…); the wallet is credited in USD
// at the admin-set rate saved on each request.
export const PHP_SYMBOL = "₱";
export const PHP_QUICK_AMOUNTS = [500, 1000, 2500, 5000, 10000, 25000];

export const formatPhp = (n) =>
  `${PHP_SYMBOL}${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const formatRate = (rate) => `${PHP_SYMBOL}${Number(rate || 0).toFixed(2)} = $1.00`;

/**
 * USD credit for a PHP payment. Same integer maths as quoteTopup() in
 * supabase/functions/api/handlers.ts - keep the two identical:
 * flat PHP fee first, then convert, rounded DOWN to the cent.
 */
export function quoteTopup(php, rate, fee = 0) {
  const phpCents = Math.round(Number(php || 0) * 100);
  const feeCents = Math.round(Number(fee || 0) * 100);
  const rateUnits = Math.round(Number(rate || 0) * 10000);
  const netCents = phpCents - feeCents;
  const usdCents =
    netCents > 0 && rateUnits > 0
      ? Number((BigInt(netCents) * BigInt(10000)) / BigInt(rateUnits))
      : 0;
  return {
    php: phpCents / 100,
    fee: feeCents / 100,
    rate: rateUnits / 10000,
    usd: usdCents / 100,
    usdCents,
  };
}

/** The live top-up settings from the (realtime) global site_settings row. */
export function useTopupConfig() {
  const { data: rows, isPending } = useSiteSettings();
  return useMemo(() => {
    const s = pickGlobalSettings(rows) || {};
    const rate = Number(s.topup_rate_php_per_usd);
    return {
      loading: isPending,
      rate: Number.isFinite(rate) && rate > 0 ? rate : null,
      fee: Number(s.topup_fee_php || 0),
      min: Number(s.topup_min_php || 0),
      max: Number(s.topup_max_php || 0),
      updatedAt: s.topup_rate_updated_at || null,
    };
  }, [rows, isPending]);
}

/** Why a PHP amount can't be submitted yet, or null when it can. */
export function topupProblem(php, cfg, t) {
  const tu = t.topup;
  if (!cfg.rate) return tu.rateNotSet;
  const n = Number(php);
  // At most 2 decimals (same tolerance as the server: 1000.1 * 100 isn't exact in floats).
  const twoDecimals = Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
  if (!Number.isFinite(n) || n <= 0 || !twoDecimals) return tu.invalidAmount;
  if (cfg.min && n < cfg.min) return tu.belowMin.replace("{min}", formatPhp(cfg.min));
  if (cfg.max && n > cfg.max) return tu.aboveMax.replace("{max}", formatPhp(cfg.max));
  if (quoteTopup(n, cfg.rate, cfg.fee).usdCents <= 0) return tu.belowFee;
  return null;
}

/** Readable message for a `topup` server error code. */
export function topupErrorText(code, t) {
  const tu = t.topup;
  const [key, arg] = String(code || "").split(":");
  switch (key) {
    case "topup_rate_not_set":
      return tu.rateNotSet;
    case "topup_rate_changed":
      return tu.rateChanged;
    case "amount_below_min":
      return tu.belowMin.replace("{min}", formatPhp(arg));
    case "amount_above_max":
      return tu.aboveMax.replace("{max}", formatPhp(arg));
    case "amount_below_fee":
      return tu.belowFee;
    case "invalid_amount":
      return tu.invalidAmount;
    case "method_unavailable":
      return tu.methodUnavailable;
    case "method_required":
      return t.wallet.chooseMethod;
    default:
      return code || tu.failed;
  }
}

/** A fresh id per submission, so a double click can't create two requests. */
export const newRequestId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
