import { describe, expect, it } from 'vitest';
import {
  addField,
  capacity,
  closeField,
  columnWeights,
  columnWidths,
  dividerRange,
  layout,
  moveDivider,
  place,
  prune,
  type Grid,
} from './grid';

// A minimum field in pixels (terminal characters plus session header and statusbar).
const MIN = { width: 660, height: 520 };
// Space for the grid inside the bay: window minus dock (64) and project tree (288 + gaps).
const LAPTOP = { width: 1100, height: 820 };
const DESKTOP_27 = { width: 2200, height: 1350 };
const WIDE_49 = { width: 4760, height: 1350 };

const fits = (area: typeof MIN, count: number) => {
  const { columns, rows } = layout(count, area, MIN);
  return area.width / columns >= MIN.width && area.height / rows >= MIN.height;
};

describe('grid layout', () => {
  it('never shrinks a field below the minimum size while it fits', () => {
    for (const area of [LAPTOP, DESKTOP_27, WIDE_49]) {
      for (let n = 1; n <= capacity(area, MIN); n++) expect(fits(area, n)).toBe(true);
    }
  });

  it('puts four and more terminals side by side on a 49-inch widescreen', () => {
    expect(layout(4, WIDE_49, MIN)).toEqual({ columns: 4, rows: 1 });
    expect(layout(5, WIDE_49, MIN)).toEqual({ columns: 5, rows: 1 });
    expect(capacity(WIDE_49, MIN)).toBe(14);
  });

  it('splits side by side first on a 27-inch screen and stacks once the width is used up', () => {
    expect(layout(2, DESKTOP_27, MIN)).toEqual({ columns: 2, rows: 1 });
    expect(layout(4, DESKTOP_27, MIN)).toEqual({ columns: 2, rows: 2 });
    expect(capacity(DESKTOP_27, MIN)).toBe(6);
  });

  it('keeps one field on a laptop and always allows one', () => {
    expect(capacity(LAPTOP, MIN)).toBe(1);
    expect(capacity({ width: 300, height: 200 }, MIN)).toBe(1);
  });

  it('shrinks the fields to share the window when they no longer fit', () => {
    // Window made smaller after adding fields (e.g. moved to the laptop screen): the
    // arrangement that keeps the fields largest, no rows below the window.
    expect(layout(4, LAPTOP, MIN)).toEqual({ columns: 2, rows: 2 });
    expect(layout(3, { width: 100, height: 100 }, MIN)).toEqual({ columns: 2, rows: 2 });
  });
});

describe('grid fields', () => {
  const grid: Grid = { fields: ['a', null, 'c'], focus: 1 };

  it('puts a session into the focused field, or focuses the field already showing it', () => {
    expect(place(grid, 'b')).toEqual({ fields: ['a', 'b', 'c'], focus: 1 });
    expect(place(grid, 'c')).toEqual({ fields: ['a', null, 'c'], focus: 2 });
    expect(place({ fields: ['a'], focus: 0 }, 'b')).toEqual({ fields: ['b'], focus: 0 });
  });

  it('adds an empty field and focuses it', () => {
    expect(addField(grid)).toEqual({ fields: ['a', null, 'c', null], focus: 3 });
  });

  it('closes a field and keeps at least one', () => {
    expect(closeField(grid, 0)).toEqual({ fields: [null, 'c'], focus: 0 });
    expect(closeField(grid, 2)).toEqual({ fields: ['a', null], focus: 1 });
    expect(closeField({ fields: ['a', 'b'], focus: 1 }, 1)).toEqual({ fields: ['a'], focus: 0 });
    expect(closeField({ fields: ['a'], focus: 0 }, 0)).toEqual({ fields: [null], focus: 0 });
  });

  it('empties fields of sessions that are gone', () => {
    expect(prune(grid, new Set(['c']))).toEqual({ fields: [null, null, 'c'], focus: 1 });
    expect(prune(grid, new Set(['a', 'c']))).toBe(grid);
  });
});

describe('column widths', () => {
  it('uses saved weights only when they match the columns, else equal ones', () => {
    expect(columnWeights([2, 1], 2)).toEqual([2, 1]);
    expect(columnWeights([2, 1], 3)).toEqual([1, 1, 1]);
    expect(columnWeights(undefined, 2)).toEqual([1, 1]);
    expect(columnWeights('x', 2)).toEqual([1, 1]);
    expect(columnWeights([1, 0], 2)).toEqual([1, 1]);
    expect(columnWeights([1, -1], 2)).toEqual([1, 1]);
    expect(columnWeights([1, Infinity], 2)).toEqual([1, 1]);
  });

  it('shares the space in proportion to the weights, so a window resize keeps them', () => {
    expect(columnWidths([1, 1], 1000)).toEqual([500, 500]);
    expect(columnWidths([3, 1], 1000)).toEqual([750, 250]);
    expect(columnWidths([3, 1], 2000)).toEqual([1500, 500]);
  });

  it('gives a column below the floor the floor and the rest to the others, as CSS grid does', () => {
    expect(columnWidths([3, 1], 1000, 300)).toEqual([700, 300]);
    expect(columnWidths([6, 3, 1], 1000, 200).map(Math.round)).toEqual([533, 267, 200]);
    expect(columnWidths([1, 1], 300, 200)).toEqual([200, 200]);
  });

  it('moves only the two columns next to the divider', () => {
    expect(moveDivider([400, 400, 400], 0, 500, 100)).toEqual([500, 300, 400]);
    expect(moveDivider([400, 400, 400], 1, 300, 100)).toEqual([400, 300, 500]);
  });

  it('keeps both neighbours at the minimum width at least', () => {
    expect(dividerRange([400, 400], 0, 300)).toEqual({ min: 300, max: 500 });
    expect(moveDivider([400, 400], 0, 100, 300)).toEqual([300, 500]);
    expect(moveDivider([400, 400], 0, 900, 300)).toEqual([500, 300]);
  });

  it('does not move a divider whose columns are already below twice the minimum', () => {
    expect(dividerRange([250, 300], 0, 300)).toEqual({ min: 250, max: 250 });
    expect(moveDivider([250, 300], 0, 400, 300)).toEqual([250, 300]);
  });
});
