/**
 * Where blocks sit in an email design. Pure functions: each takes the list of
 * blocks and returns a new one (or the same one when nothing changes).
 *
 * The email is a list of blocks. A "columns" block holds 2 or 3 columns, each
 * with its own list; columns can't be put inside columns.
 *
 * A place is described relative to what is already there:
 *   { where: "before" | "after" | "left" | "right", id }   next to a block
 *   { where: "into", rowId, colId }                        an empty column
 *   { where: "end" }                                       last in the email
 */
export const MAX_COLUMNS = 3;
export const MIN_COLUMN = 25; // percent

export const newId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export const newColumn = (blocks = []) => ({ id: newId(), width: 50, blocks });
const equalWidths = (columns) => columns.map((c) => ({ ...c, width: 100 / columns.length }));
export const columnsBlock = (columns) => ({ id: newId(), type: "columns", valign: "top", columns: equalWidths(columns) });

/** A copy with its own ids, so selecting or moving one never affects the other. */
export const copyBlock = (block) => ({
  ...block,
  id: newId(),
  ...(block.type === "columns" ? { columns: block.columns.map((c) => ({ ...c, id: newId(), blocks: c.blocks.map(copyBlock) })) } : {}),
});

/** { block, siblings, index, row, column } or null. row and column are null outside columns. */
export function findBlock(blocks, id) {
  const index = blocks.findIndex((b) => b.id === id);
  if (index >= 0) return { block: blocks[index], siblings: blocks, index, row: null, column: null };
  for (const row of blocks) {
    for (const column of row.columns || []) {
      const i = column.blocks.findIndex((b) => b.id === id);
      if (i >= 0) return { block: column.blocks[i], siblings: column.blocks, index: i, row, column };
    }
  }
  return null;
}

export const patchBlock = (blocks, id, values) =>
  blocks.map((b) => {
    if (b.id === id) return { ...b, ...values };
    if (!b.columns) return b;
    return { ...b, columns: b.columns.map((c) => ({ ...c, blocks: patchBlock(c.blocks, id, values) })) };
  });

/** Replaces one column's blocks. */
const patchColumn = (blocks, rowId, colId, change) =>
  blocks.map((b) => (b.id === rowId
    ? { ...b, columns: b.columns.map((c) => (c.id === colId ? { ...c, blocks: change(c.blocks) } : c)) }
    : b));

/** Removes a block. Its column stays, empty if it was the only one in it. */
export function removeBlock(blocks, id) {
  const at = findBlock(blocks, id);
  if (!at) return blocks;
  const without = (list) => list.filter((b) => b.id !== id);
  return at.row ? patchColumn(blocks, at.row.id, at.column.id, without) : without(blocks);
}

export function insertBlock(blocks, block, place) {
  if (place.where === "end") return [...blocks, block];
  if (place.where === "into") return patchColumn(blocks, place.rowId, place.colId, (list) => [...list, block]);
  const at = findBlock(blocks, place.id);
  if (!at) return [...blocks, block];

  if (place.where === "before" || place.where === "after") {
    const add = (list) => list.toSpliced(at.index + (place.where === "after" ? 1 : 0), 0, block);
    return at.row ? patchColumn(blocks, at.row.id, at.column.id, add) : add(blocks);
  }

  // Left or right: a new column next to the block's own, or a new row of two.
  const before = place.where === "left";
  if (!at.row) {
    const pair = [newColumn([at.block]), newColumn([block])];
    return blocks.with(at.index, columnsBlock(before ? pair.reverse() : pair));
  }
  const position = at.row.columns.indexOf(at.column) + (before ? 0 : 1);
  const columns = equalWidths(at.row.columns.toSpliced(position, 0, newColumn([block])));
  return blocks.map((b) => (b.id === at.row.id ? { ...b, columns } : b));
}

/** Takes away a column. A row left with one column becomes ordinary blocks again. */
export function removeColumn(blocks, rowId, colId) {
  return blocks.flatMap((row) => {
    if (row.id !== rowId) return [row];
    const columns = row.columns.filter((c) => c.id !== colId);
    if (columns.length < 2) return columns.flatMap((c) => c.blocks);
    const total = columns.reduce((sum, c) => sum + c.width, 0);
    return [{ ...row, columns: columns.map((c) => ({ ...c, width: (c.width / total) * 100 })) }];
  });
}

/** Moves a block. A column it leaves empty goes away with it. */
export function moveBlock(blocks, id, place) {
  const from = findBlock(blocks, id);
  if (!from || place.id === id) return blocks;
  const moved = insertBlock(removeBlock(blocks, id), from.block, place);
  const emptied = from.row && from.column.blocks.length === 1 && place.colId !== from.column.id;
  return emptied ? removeColumn(moved, from.row.id, from.column.id) : moved;
}

/** Can a block go beside this one? False in a full row, unless the block only moves within it. */
export function canGoBeside(blocks, id, movingId) {
  const at = findBlock(blocks, id);
  if (!at || at.block.type === "columns") return false;
  if (!at.row || at.row.columns.length < MAX_COLUMNS) return true;
  const moving = movingId && findBlock(blocks, movingId);
  return !!moving && moving.row?.id === at.row.id && moving.column.blocks.length === 1;
}

/** Sets the width of column `index`; the one to its right gives or takes the difference. */
export function resizeColumn(blocks, rowId, index, percent) {
  return blocks.map((row) => {
    if (row.id !== rowId) return row;
    const both = row.columns[index].width + row.columns[index + 1].width;
    const left = Math.min(both - MIN_COLUMN, Math.max(MIN_COLUMN, Math.round(percent / 5) * 5));
    if (left === row.columns[index].width) return row;
    return { ...row, columns: row.columns.map((c, i) => (i === index ? { ...c, width: left } : i === index + 1 ? { ...c, width: both - left } : c)) };
  });
}

/** Changes how many columns a row has. Blocks of a removed column join the one before it. */
export function setColumnCount(row, count) {
  const columns = [...row.columns];
  while (columns.length < count) columns.push(newColumn());
  while (columns.length > count) {
    const last = columns.pop();
    const previous = columns.pop();
    columns.push({ ...previous, blocks: [...previous.blocks, ...last.blocks] });
  }
  return { columns: equalWidths(columns) };
}
