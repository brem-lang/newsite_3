import React, { createContext, useContext } from "react";
import { cn } from "@/lib/utils";

// The platform trades in US dollars only. There is no currency switcher:
// every price, bid, balance and charge is in USD. Members top up in PHP at the
// admin-set rate (src/lib/topup.js); only the top-up screens show PHP.
export const CURRENCY_CODE = "USD";
export const CURRENCY_SYMBOL = "$";

// One price format for the whole site: "$6,750.00" (thousands separator,
// two decimals, Latin digits in every language). Negative: "−$5.00".
const NUMBER_FORMAT = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "6,750.00", for places that show the symbol separately. */
export function formatNumber(n) {
  return NUMBER_FORMAT.format(Number(n) || 0);
}

/** "$6,750.00" */
export function formatMoney(n) {
  const v = Number(n) || 0;
  return `${v < 0 ? "−" : ""}${CURRENCY_SYMBOL}${NUMBER_FORMAT.format(Math.abs(v))}`;
}

const VALUE = { code: CURRENCY_CODE, symbol: CURRENCY_SYMBOL, format: formatMoney };

const CurrencyContext = createContext(VALUE);

export function CurrencyProvider({ children }) {
  return <CurrencyContext.Provider value={VALUE}>{children}</CurrencyContext.Provider>;
}

// codeClassName is kept for older callers; the price no longer shows "USD".
export function Money({ amount, className, codeClassName: _codeClassName }) {
  return <span className={cn("tabular-nums", className)} dir="ltr">{formatMoney(amount)}</span>;
}

export function useCurrency() {
  return useContext(CurrencyContext);
}
