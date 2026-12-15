import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3, GripVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * Admin table columns the staff member can show/hide and reorder.
 * `defs`: [{ id, label, sortKey?, defaultHidden? }]. The choice is saved in
 * this browser (localStorage, per `storageKey`), so it survives a reload.
 * Returns the visible columns in their chosen order plus the menu state.
 */
export function useTableColumns(storageKey, defs) {
  const ids = useMemo(() => defs.map((d) => d.id), [defs]);
  const [state, setState] = useState(() => {
    const base = { order: ids, hidden: defs.filter((d) => d.defaultHidden).map((d) => d.id) };
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
      if (saved && Array.isArray(saved.order)) {
        // Keep saved order, drop columns that no longer exist, append new ones.
        const order = [...saved.order.filter((id) => ids.includes(id)), ...ids.filter((id) => !saved.order.includes(id))];
        return { order, hidden: (saved.hidden || []).filter((id) => ids.includes(id)) };
      }
    } catch { /* ignore a broken saved value */ }
    return base;
  });

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* storage full or blocked */ }
  }, [storageKey, state]);

  const toggle = useCallback((id) => setState((s) => ({
    ...s,
    hidden: s.hidden.includes(id) ? s.hidden.filter((x) => x !== id) : [...s.hidden, id],
  })), []);
  const move = useCallback((from, to) => setState((s) => {
    if (from === to) return s;
    const order = [...s.order];
    const [it] = order.splice(from, 1);
    order.splice(to, 0, it);
    return { ...s, order };
  }), []);
  const reset = useCallback(() => setState({ order: ids, hidden: defs.filter((d) => d.defaultHidden).map((d) => d.id) }), [ids, defs]);

  const byId = useMemo(() => Object.fromEntries(defs.map((d) => [d.id, d])), [defs]);
  const columns = state.order.filter((id) => !state.hidden.includes(id)).map((id) => byId[id]);
  return { columns, order: state.order.map((id) => byId[id]), hidden: state.hidden, toggle, move, reset };
}

/** "Columns" button + popover: tick to show/hide, drag the handle to reorder. */
export function ColumnsMenu({ table }) {
  const [dragIndex, setDragIndex] = useState(null);
  const [overIndex, setOverIndex] = useState(null);
  const visibleCount = table.order.length - table.hidden.length;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 px-4 text-xs">
          <Columns3 className="w-3.5 h-3.5" />Columns
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0">
        <div className="flex items-start justify-between gap-3 border-b border-border px-3 py-2.5">
          <div>
            <p className="text-sm font-semibold">Toggle columns</p>
            <p className="text-[11px] text-muted-foreground">Drag to reorder</p>
          </div>
          <button type="button" onClick={table.reset} className="text-[11px] font-medium text-muted-foreground hover:text-foreground">
            Reset
          </button>
        </div>
        <ul className="max-h-80 overflow-y-auto py-1">
          {table.order.map((col, i) => {
            const shown = !table.hidden.includes(col.id);
            return (
              <li
                key={col.id}
                draggable
                onDragStart={(e) => { setDragIndex(i); e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={(e) => { e.preventDefault(); setOverIndex(i); }}
                onDragLeave={() => setOverIndex((x) => (x === i ? null : x))}
                onDrop={(e) => { e.preventDefault(); if (dragIndex != null) table.move(dragIndex, i); setDragIndex(null); setOverIndex(null); }}
                onDragEnd={() => { setDragIndex(null); setOverIndex(null); }}
                className={cn(
                  "flex items-center gap-2 px-2 py-1.5 text-sm",
                  dragIndex === i && "opacity-40",
                  overIndex === i && dragIndex !== i && "bg-accent/10",
                )}
              >
                <GripVertical className="w-4 h-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden="true" />
                <label className="flex flex-1 cursor-pointer items-center gap-2">
                  {/* Keep at least one column on screen. */}
                  <Checkbox checked={shown} disabled={shown && visibleCount <= 1} onCheckedChange={() => table.toggle(col.id)} />
                  {col.label}
                </label>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Table header cell that sorts by `sortKey` (click: A-Z, again: Z-A). */
export function SortHeader({ label, sortKey, sort, onSort, className }) {
  if (!sortKey) return <th className={cn("text-start font-medium px-4 py-3", className)}>{label}</th>;
  const active = sort.replace(/^-/, "") === sortKey;
  const desc = active && sort.startsWith("-");
  const Icon = !active ? ArrowUpDown : desc ? ArrowDown : ArrowUp;
  return (
    <th className={cn("text-start font-medium px-4 py-3", className)} aria-sort={active ? (desc ? "descending" : "ascending") : "none"}>
      <button
        type="button"
        onClick={() => onSort(active && !desc ? `-${sortKey}` : sortKey)}
        className={cn("inline-flex items-center gap-1.5 hover:text-foreground", active && "text-foreground")}
      >
        {label}
        <Icon className={cn("w-3.5 h-3.5", !active && "opacity-50")} />
      </button>
    </th>
  );
}
