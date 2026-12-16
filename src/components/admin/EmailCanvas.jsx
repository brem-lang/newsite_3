import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, GripVertical, Trash2 } from "lucide-react";
import { BLOCK_TYPES, blockSummary } from "@/lib/emailBlocks";
import { canGoBeside, findBlock } from "@/lib/emailLayout";
import { cn } from "@/lib/utils";

// The email is 560px wide plus its side margins; a desktop inbox shows all of it.
const DESKTOP_WIDTH = 640;
const PHONE_WIDTH = 375;
/** Side margin inside the email (emailRender.ts); content is 496px wide. */
const MARGIN = 32;

/**
 * Puts the rendered email into the frame. Only rows that changed are replaced,
 * so images elsewhere don't reload and flicker on every keystroke.
 */
function writeEmail(doc, html) {
  const rowsOf = (d) => d.querySelector("table table")?.tBodies[0];
  const current = rowsOf(doc);
  if (!current) {
    doc.open();
    doc.write(html);
    doc.close();
    return;
  }
  const next = rowsOf(new DOMParser().parseFromString(html, "text/html"));
  const unused = [...current.children];
  current.replaceChildren(...[...next.children].map((row) => {
    const same = unused.findIndex((old) => old.outerHTML === row.outerHTML);
    return same < 0 ? doc.importNode(row, true) : unused.splice(same, 1)[0];
  }));
}

/**
 * The email itself, as a drop area. It is always laid out at its real width
 * (desktop or phone) and scaled down when the panel is narrower.
 *
 * The email sits in an isolated frame that scripts can't run in. It is written
 * into an empty frame because the site's security policy (frame-src 'none')
 * stops frames from loading pages. Clicks, dragging and the toolbar live in a
 * layer above it, with one box per block measured from the frame.
 *
 * `drag` is what is being dragged: { type } from the palette, { id } for a
 * block already in the email, or null. Places are described in emailLayout.js.
 */
export default function EmailCanvas({
  html, phone, blocks, auctions, selectedId, revealId, readOnly, full, isLocked,
  drag, onDrag, onSelect, onAdd, onMove, onDuplicate, onRemove, onResize,
}) {
  const area = useRef(null);
  const page = useRef(null);
  const frame = useRef(null);
  const [room, setRoom] = useState(DESKTOP_WIDTH);
  const [layout, setLayout] = useState({ height: 600, boxes: {}, columns: {}, empty: null });
  const [place, setPlace] = useState(null);

  const width = phone ? PHONE_WIDTH : DESKTOP_WIDTH;
  const scale = Math.min(1, room / width);

  useLayoutEffect(() => {
    const el = area.current;
    const update = () => setRoom(el.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const measure = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.body) return;
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, left: r.left, width: r.width, height: r.height, bottom: r.bottom, right: r.right };
    };
    const all = (name) => Object.fromEntries([...doc.querySelectorAll(`[${name}]`)].map((el) => [el.getAttribute(name), rect(el)]));
    const empty = doc.querySelector("[data-empty]");
    setLayout({
      height: Math.ceil(doc.body.getBoundingClientRect().height),
      boxes: all("data-block"),
      columns: all("data-column"),
      empty: empty && rect(empty),
    });
  }, []);

  useLayoutEffect(() => {
    const doc = frame.current.contentDocument;
    writeEmail(doc, html);
    measure();
    // Images arriving and the phone / desktop switch change the layout later.
    const observer = new ResizeObserver(measure);
    observer.observe(doc.body);
    return () => observer.disconnect();
  }, [html, measure]);

  // Show a block that was just added from the palette.
  useEffect(() => {
    if (revealId) page.current?.querySelector(`[data-box="${revealId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [revealId]);

  useEffect(() => { if (!drag) setPlace(null); }, [drag]);

  /* ------------------------------ dropping ------------------------------ */

  /** The place under the pointer, or null where a drop would change nothing. */
  const placeAt = (e) => {
    const origin = page.current.getBoundingClientRect();
    const x = (e.clientX - origin.left) / scale;
    const y = (e.clientY - origin.top) / scale;
    const { boxes, columns } = layout;
    if (!blocks.length) return { where: "end" };

    const type = drag.type || findBlock(blocks, drag.id)?.block.type;
    // Columns, the code and the confirm button always take the full width.
    const fullWidth = type === "columns" || !!BLOCK_TYPES[type]?.account;
    const under = (list) => list.find((b) => y < (boxes[b.id]?.bottom ?? 0)) || list[list.length - 1];

    /** Outer quarters of a block: beside it. Otherwise above or below. */
    const near = (block) => {
      if (block.id === drag.id) return null;
      const box = boxes[block.id];
      if (!box) return null;
      const across = (x - box.left) / box.width;
      const beside = !fullWidth && !phone && !BLOCK_TYPES[block.type]?.account && canGoBeside(blocks, block.id, drag.id);
      if (beside && across < 0.25) return { where: "left", id: block.id };
      if (beside && across > 0.75) return { where: "right", id: block.id };
      return { where: y < box.top + box.height / 2 ? "before" : "after", id: block.id };
    };

    const root = under(blocks);
    const box = boxes[root.id];
    // The thin top and bottom edges of a row mean above and below the row.
    const insideRow = root.type === "columns" && !fullWidth && box && y > box.top + 8 && y < box.bottom - 8;
    if (!insideRow) return near(root);
    const distance = (c) => {
      const r = columns[c.id];
      return r ? Math.max(r.left - x, x - r.right, 0) + Math.max(r.top - y, y - r.bottom, 0) : Infinity;
    };
    const column = [...root.columns].sort((a, b) => distance(a) - distance(b))[0];
    return column.blocks.length ? near(under(column.blocks)) : { where: "into", rowId: root.id, colId: column.id };
  };
  const onDragOver = (e) => {
    if (!drag) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = drag.type ? "copy" : "move";
    setPlace(placeAt(e));
  };
  const onDrop = (e) => {
    if (!drag) return;
    e.preventDefault();
    const target = placeAt(e);
    setPlace(null); // the blocks it refers to are about to move
    if (target && drag.type) onAdd(drag.type, target);
    else if (target) onMove(drag.id, target);
    onDrag(null);
  };

  /* ------------------------------- drawing ------------------------------- */

  const scaled = (r) => ({ top: r.top * scale, left: r.left * scale, width: r.width * scale, height: r.height * scale });

  /** The line (or filled area) showing where a drop lands. */
  const marker = (() => {
    if (!place || !drag) return null;
    if (place.where === "end") return layout.empty && { area: layout.empty };
    if (place.where === "into") return layout.columns[place.colId] && { area: layout.columns[place.colId] };
    const at = findBlock(blocks, place.id);
    const box = layout.boxes[place.id];
    if (!at || !box) return null;
    if (place.where === "before" || place.where === "after") {
      return { line: { top: (place.where === "before" ? box.top : box.bottom) - 3, left: box.left, width: box.width, height: 6 } };
    }
    const tall = at.row ? layout.boxes[at.row.id] : box;
    if (!tall) return null;
    const inset = at.row ? 0 : MARGIN / 2;
    const left = place.where === "left" ? box.left + inset : box.right - inset;
    return { line: { top: tall.top, left: left - 3, width: 6, height: tall.height } };
  })();

  const found = selectedId ? findBlock(blocks, selectedId) : null;
  const selected = found?.block;
  const selectedBox = selected && layout.boxes[selected.id];
  const activeRow = !drag && !phone && !readOnly && (found?.row || (selected?.type === "columns" && selected));
  // Rows first, so the boxes of the blocks inside them are on top.
  const everyBlock = blocks.flatMap((b) => [b, ...(b.columns || []).flatMap((c) => c.blocks.map((child) => ({ ...child, inColumn: true })))]);

  return (
    <div
      ref={area}
      data-canvas
      onDragOver={onDragOver}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setPlace(null); }}
      onDrop={onDrop}
      onClick={(e) => { if (!e.target.closest("[data-box],[role=toolbar],[role=separator]")) onSelect(null); }}
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-[#eef1f5] [scrollbar-gutter:stable]"
    >
      <div ref={page} className="relative mx-auto" style={{ width: width * scale, height: layout.height * scale }}>
        <iframe
          ref={frame}
          title="Email preview"
          sandbox="allow-same-origin"
          tabIndex={-1}
          className="pointer-events-none absolute left-0 top-0 max-w-none origin-top-left border-0"
          style={{ width, height: layout.height, transform: `scale(${scale})` }}
        />

        {everyBlock.map((b) => {
          const box = layout.boxes[b.id];
          if (!box) return null;
          const label = BLOCK_TYPES[b.type]?.label || "Block";
          const summary = blockSummary(b, auctions);
          const isSelected = b.id === selectedId && !drag; // only the drop line shows while dragging
          return (
            <div
              key={b.id}
              data-box={b.id}
              role="button"
              tabIndex={0}
              aria-pressed={isSelected}
              aria-label={summary ? `${label}: ${summary}` : label}
              draggable={!readOnly}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", label);
                onDrag({ id: b.id });
              }}
              onDragEnd={() => onDrag(null)}
              onClick={() => onSelect(b.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(b.id); }
                if (e.key === "Delete" && !readOnly && !isLocked(b)) onRemove(b);
              }}
              style={scaled(box)}
              className={cn(
                "group absolute outline-none focus-visible:ring-2 focus-visible:ring-[#0e7490]",
                readOnly ? "cursor-pointer" : "cursor-grab active:cursor-grabbing",
                isSelected ? "ring-2 ring-[#0e7490]" : "hover:ring-2 hover:ring-[#0e7490]/40",
                drag?.id === b.id && "bg-[#eef1f5]/70",
              )}
            >
              {!readOnly && (
                <span className={cn("absolute top-1/2 -translate-y-1/2 rounded bg-white/90 text-[#0e7490]",
                  b.inColumn ? "-left-2" : "left-1", isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100")}>
                  <GripVertical className="h-4 w-4" aria-hidden="true" />
                </span>
              )}
            </div>
          );
        })}

        {activeRow && activeRow.columns.slice(0, -1).map((c, i) => {
          const box = layout.columns[c.id];
          const row = layout.boxes[activeRow.id];
          if (!box || !row) return null;
          const set = (percent) => onResize(activeRow.id, i, percent);
          return (
            <div
              key={c.id}
              role="separator"
              aria-orientation="vertical"
              aria-label={`Width of column ${i + 1}`}
              aria-valuenow={Math.round(c.width)}
              aria-valuemin={25}
              aria-valuemax={75}
              tabIndex={0}
              title="Drag to change the column widths"
              onPointerDown={(e) => { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const x = (e.clientX - page.current.getBoundingClientRect().left) / scale;
                set(((x - box.left) / (row.width - 2 * MARGIN)) * 100);
              }}
              onKeyDown={(e) => {
                const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
                if (step) { e.preventDefault(); set(c.width + step); }
              }}
              className="absolute z-10 grid w-3 -translate-x-1/2 cursor-col-resize touch-none place-items-center outline-none focus-visible:ring-2 focus-visible:ring-[#0e7490]"
              style={{ top: row.top * scale, left: box.right * scale, height: row.height * scale }}
            >
              <span className="h-full w-0.5 rounded-full bg-[#0e7490]/50" />
              <span className="absolute h-6 w-2 rounded-full bg-[#0e7490]" />
            </div>
          );
        })}

        {marker?.area && <div data-drop-mark className="pointer-events-none absolute z-30 rounded-xl bg-[#f97316]/15 ring-2 ring-[#f97316]" style={scaled(marker.area)} />}
        {marker?.line && <div data-drop-mark className="pointer-events-none absolute z-30 rounded-full bg-[#f97316]" style={scaled(marker.line)} />}

        {selectedBox && !readOnly && !drag && (
          <div role="toolbar" aria-label="Block actions"
            className="absolute z-20 flex -translate-y-full gap-0.5 rounded-t-lg bg-[#0e7490] p-0.5 text-white"
            style={{ top: selectedBox.top * scale - 2, right: (width - selectedBox.right) * scale - 2 }}>
            {[
              ["Move up", ArrowUp, () => onMove(selected.id, { where: "before", id: found.siblings[found.index - 1].id }), found.index === 0],
              ["Move down", ArrowDown, () => onMove(selected.id, { where: "after", id: found.siblings[found.index + 1].id }), found.index === found.siblings.length - 1],
              ["Duplicate", Copy, () => onDuplicate(selected), full || !!BLOCK_TYPES[selected.type]?.account],
              [isLocked(selected) ? "This email needs this block" : "Delete", Trash2, () => onRemove(selected), isLocked(selected)],
            ].map(([label, Icon, action, disabled]) => (
              <button key={label} type="button" onClick={action} disabled={disabled} aria-label={label} title={label}
                className="grid h-7 w-7 place-items-center rounded hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-40">
                <Icon className="h-4 w-4" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
