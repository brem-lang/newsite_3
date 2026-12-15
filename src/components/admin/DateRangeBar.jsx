import React from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateTimePicker, toLocalInput } from "@/components/ui/date-time-picker";
import { cn } from "@/lib/utils";

/**
 * Date range filter for admin tables: quick presets (Today ... Last month,
 * All, Custom), From / To pickers, arrows that step the range back or
 * forward by its own length, and a Refresh button. Dates are local time.
 *
 * value: { preset, from: Date | null, to: Date | null } (see rangeFor).
 * onChange(nextValue). Pass `from` / `to` as ISO strings to the server.
 */
export const DATE_PRESETS = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "thisWeek", label: "This Week" },
  { id: "lastWeek", label: "Last Week" },
  { id: "thisMonth", label: "This Month" },
  { id: "lastMonth", label: "Last Month" },
  { id: "all", label: "All" },
  { id: "custom", label: "Custom" },
];

const DAY = 86_400_000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
// Weeks start on Monday.
const startOfWeek = (d) => {
  const s = startOfDay(d);
  return new Date(s.getFullYear(), s.getMonth(), s.getDate() - ((s.getDay() + 6) % 7));
};
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());

/** The { preset, from, to } a preset id stands for, as of `now`. */
export function rangeFor(preset, now = new Date()) {
  const today = startOfDay(now);
  switch (preset) {
    case "today": return { preset, from: today, to: endOfDay(today) };
    case "yesterday": { const y = addDays(today, -1); return { preset, from: y, to: endOfDay(y) }; }
    case "thisWeek": { const s = startOfWeek(now); return { preset, from: s, to: endOfDay(addDays(s, 6)) }; }
    case "lastWeek": { const s = addDays(startOfWeek(now), -7); return { preset, from: s, to: endOfDay(addDays(s, 6)) }; }
    case "thisMonth": return { preset, from: new Date(now.getFullYear(), now.getMonth(), 1), to: endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
    case "lastMonth": return { preset, from: new Date(now.getFullYear(), now.getMonth() - 1, 1), to: endOfDay(new Date(now.getFullYear(), now.getMonth(), 0)) };
    default: return { preset: "all", from: null, to: null };
  }
}

const isMonthRange = (from, to) =>
  from && to && from.getDate() === 1 && from.getHours() === 0 && from.getMinutes() === 0 &&
  to.getTime() === endOfDay(new Date(from.getFullYear(), from.getMonth() + 1, 0)).getTime();

/** "1d", "7d", "1mo" for the step arrows. */
function spanLabel(from, to) {
  if (!from || !to) return "—";
  if (isMonthRange(from, to)) return "1mo";
  const days = Math.max(1, Math.round((to.getTime() + 1 - from.getTime()) / DAY));
  return `${days}d`;
}

/** The same-length range just before (dir -1) or after (dir +1). */
function shift({ from, to }, dir) {
  if (isMonthRange(from, to)) {
    const f = new Date(from.getFullYear(), from.getMonth() + dir, 1);
    return { preset: "custom", from: f, to: endOfDay(new Date(f.getFullYear(), f.getMonth() + 1, 0)) };
  }
  const len = to.getTime() - from.getTime() + 1;
  return { preset: "custom", from: new Date(from.getTime() + dir * len), to: new Date(to.getTime() + dir * len) };
}

export default function DateRangeBar({ value, onChange, onRefresh, refreshing = false, className }) {
  const { preset, from, to } = value;
  const canStep = !!(from && to);

  const pickFrom = (local) => {
    const d = local ? new Date(local) : null;
    onChange({ preset: "custom", from: d, to: to && d && to < d ? endOfDay(d) : to });
  };
  const pickTo = (local) => {
    // A picked minute covers that whole minute.
    const d = local ? new Date(new Date(local).getTime() + 59_999) : null;
    onChange({ preset: "custom", from: from && d && from > d ? startOfDay(d) : from, to: d });
  };

  return (
    <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2", className)}>
      <nav className="flex flex-wrap items-center gap-1" aria-label="Date range">
        {DATE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => onChange(p.id === "custom" ? { ...value, preset: "custom" } : rangeFor(p.id))}
            className={cn(
              "px-2.5 py-1.5 text-sm transition-colors border-b-2",
              preset === p.id ? "border-foreground font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {p.label}
          </button>
        ))}
      </nav>

      <div className="ms-auto flex flex-wrap items-center gap-2">
        <DateTimePicker
          value={from ? toLocalInput(from) : ""}
          onChange={pickFrom}
          defaultTime="00:00"
          placeholder="Any"
          labelPrefix="From:"
          clearable={false}
          triggerClassName="h-9 rounded-lg px-3 text-xs"
          className="w-[210px]"
        />
        <DateTimePicker
          value={to ? toLocalInput(to) : ""}
          onChange={pickTo}
          defaultTime="23:59"
          placeholder="Any"
          labelPrefix="To:"
          clearable={false}
          triggerClassName="h-9 rounded-lg px-3 text-xs"
          className="w-[210px]"
        />
        <div className="inline-flex h-9 items-center rounded-lg border border-input">
          <Button type="button" variant="ghost" size="iconSm" className="h-full rounded-e-none" disabled={!canStep}
            onClick={() => onChange(shift(value, -1))} aria-label="Previous range">
            <ChevronLeft className="w-4 h-4" />
          </Button>
          <span className="px-2 text-xs tabular-nums text-muted-foreground min-w-[2.5rem] text-center">{spanLabel(from, to)}</span>
          <Button type="button" variant="ghost" size="iconSm" className="h-full rounded-s-none" disabled={!canStep}
            onClick={() => onChange(shift(value, 1))} aria-label="Next range">
            <ChevronRight className="w-4 h-4" />
          </Button>
        </div>
        {onRefresh && (
          <Button type="button" variant="outline" size="sm" className="gap-1.5 px-4 text-xs" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={cn("w-3.5 h-3.5", refreshing && "animate-spin")} />Refresh
          </Button>
        )}
      </div>
    </div>
  );
}
