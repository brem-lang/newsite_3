import React from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { currencySymbol } from "@/lib/topup";

/**
 * Which currency the member pays in. Hidden when only one is open: there is
 * nothing to choose. `currencies` are normalised topup_rates rows.
 */
export default function CurrencyPicker({ currencies, value, onChange, label, size = "default", className }) {
  if (!currencies || currencies.length < 2) return null;
  const small = size === "sm";
  return (
    <div className={className}>
      {label ? (
        <p className={cn(small ? "text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-1.5" : "text-sm font-semibold mb-2")}>
          {label}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={label}>
        {currencies.map((r) => {
          const active = r.currency === value;
          return (
            <Button
              key={r.currency}
              type="button"
              role="radio"
              aria-checked={active}
              variant={active ? "gold" : "outline"}
              size={small ? "sm" : "default"}
              onClick={() => onChange(r.currency)}
              className={cn("gap-1.5 tabular-nums", small ? "min-h-9 px-3 text-[12px]" : "tap-44 px-3 text-sm", !active && "text-muted-foreground")}
            >
              <span className="font-bold">{currencySymbol(r.currency)}</span>
              {r.currency}
              {r.name && !small ? <span className="hidden text-xs font-normal opacity-70 sm:inline">· {r.name}</span> : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
