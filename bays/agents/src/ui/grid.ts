/** Width and height in CSS pixels. */
export interface Size {
  width: number;
  height: number;
}

/** Fields of the workspace, each showing one session or none; one field has the focus. */
export interface Grid {
  fields: (string | null)[];
  focus: number;
}

/**
 * Columns and rows for `count` fields: the arrangement whose fields stay furthest above the
 * minimum size. If none keeps every field at the minimum (window made smaller after adding
 * fields), the one whose fields shrink least; the fields always share the window.
 */
export function layout(count: number, area: Size, min: Size): { columns: number; rows: number } {
  let best = { columns: 1, rows: count, scale: 0 };
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);
    const scale = Math.min(area.width / columns / min.width, area.height / rows / min.height);
    if (scale > best.scale) best = { columns, rows, scale };
  }
  return { columns: best.columns, rows: best.rows };
}

/** How many fields fit at the minimum size; one always does. */
export function capacity(area: Size, min: Size): number {
  return Math.max(1, Math.floor(area.width / min.width) * Math.floor(area.height / min.height));
}

/** Shows a session: focuses the field that already has it, else puts it into the focused field. */
export function place(grid: Grid, id: string): Grid {
  const index = grid.fields.indexOf(id);
  if (index !== -1) return { ...grid, focus: index };
  const fields = [...grid.fields];
  fields[grid.focus] = id;
  return { ...grid, fields };
}

export function addField(grid: Grid): Grid {
  return { fields: [...grid.fields, null], focus: grid.fields.length };
}

/** Removes a field (its session keeps running); the last field is emptied instead. */
export function closeField(grid: Grid, index: number): Grid {
  if (grid.fields.length === 1) return { fields: [null], focus: 0 };
  const fields = grid.fields.filter((_, i) => i !== index);
  const focus = grid.focus > index ? grid.focus - 1 : Math.min(grid.focus, fields.length - 1);
  return { fields, focus };
}

/** Empties fields whose session no longer exists; unchanged grids keep their identity. */
export function prune(grid: Grid, ids: Set<string>): Grid {
  if (grid.fields.every((id) => id === null || ids.has(id))) return grid;
  return { ...grid, fields: grid.fields.map((id) => (id && ids.has(id) ? id : null)) };
}

/** Relative column widths: the saved ones if there is one positive number per column, else equal. */
export function columnWeights(saved: unknown, columns: number): number[] {
  const valid =
    Array.isArray(saved) &&
    saved.length === columns &&
    saved.every((w) => typeof w === 'number' && Number.isFinite(w) && w > 0);
  return valid ? (saved as number[]) : Array<number>(columns).fill(1);
}

/**
 * Column widths in pixels as CSS grid lays out `minmax(floor, <weight>fr)`: `space` (the grid
 * without its gaps) shared by the weights; a column whose share is below `floor` gets `floor`
 * and the others share the rest.
 */
export function columnWidths(weights: number[], space: number, floor = 0): number[] {
  const fixed = new Set<number>();
  for (;;) {
    const free = space - fixed.size * floor;
    const sum = weights.reduce((a, w, i) => (fixed.has(i) ? a : a + w), 0);
    const widths = weights.map((w, i) => (fixed.has(i) ? floor : (free * w) / sum));
    const under = widths.findIndex((w, i) => !fixed.has(i) && w < floor);
    if (under === -1) return widths;
    fixed.add(under);
  }
}

/**
 * Widths the left column of divider `index` (between columns `index` and `index + 1`) may get:
 * neither neighbour below `min`. Neighbours already too narrow for that keep their widths.
 */
export function dividerRange(widths: number[], index: number, min: number) {
  const left = widths[index]!;
  const pair = left + widths[index + 1]!;
  return pair < 2 * min ? { min: left, max: left } : { min, max: pair - min };
}

/** Gives the left column of divider `index` the width `left` (within its range); others stay. */
export function moveDivider(widths: number[], index: number, left: number, min: number): number[] {
  const range = dividerRange(widths, index, min);
  const next = Math.min(range.max, Math.max(range.min, left));
  const moved = [...widths];
  moved[index + 1] = widths[index]! + widths[index + 1]! - next;
  moved[index] = next;
  return moved;
}
