# ADR 0053 – Dividers between grid columns

Status: accepted 2026-12-15. Extends [ADR 0010](0010-grid-and-bay-windows.md)
and [ADR 0048](0048-grid-shrinks-instead-of-scrolling.md).

## Context

The grid of the agent bay gave every column the same width. With two or more
fields side by side, one agent often needs a wider terminal (a diff, a log)
while the one next to it only waits. The person wants to move the border
between neighbouring fields.

## Decision

- Between two grid columns there is a divider (`role="separator"`,
  `aria-orientation="vertical"`, focusable). It is a child of `.grid`, placed
  absolutely on the column to its right and centred in the gap before it, so it
  needs no pixel position of its own and spans all rows.
- Column widths are weights: `gridTemplateColumns` is
  `minmax(<floor>px, <weight>fr)` per column. A window resize therefore keeps
  the proportions; the floor of ADR 0048 still applies.
- Moving a divider changes only the two columns next to it (`moveDivider` in
  `bays/agents/src/ui/grid.ts`). Neither may get narrower than a field of
  60 characters (`MIN_COLUMNS` plus chrome, the same minimum as "Add field").
  Neighbours already below twice that minimum (window made smaller) keep their
  widths.
- While a divider is dragged only the divider moves (`transform`); the columns
  change on release. Each shell gets one new size per drag instead of one per
  mouse move (`e2e/grid-splitter.spec.ts`).
- Keyboard: Left/Right arrow move by 4 characters, Home/End to the limits.
  `aria-valuenow`/`-min`/`-max` are the left column's share of the two columns
  in percent. Double click gives all columns the same width again.
- The weights are stored like the grid in the bay's `localStorage` (key
  `columnWidths`) and are back after a restart. They apply only while the grid
  has as many columns as weights; a different number of columns starts with
  equal widths, and the stored weights wait for the old number to return.
- Only columns get dividers. Rows keep equal heights.

## Consequences

- In a grid of two rows a divider moves the column in both rows.
- A drag shows no live terminal reflow; the content follows on release.
- A stored width set at one window size is a share, not a character count: in a
  smaller window both columns shrink in proportion, down to the floor.

## Alternatives

- **Resize live while dragging, throttled:** the panes follow the mouse, but
  every step refits the terminals and sends the shells a size; a throttle still
  sends several sizes per drag, and readline redraws its prompt for each one
  (see the pitfall on size changes in `bays/agents/CLAUDE.md`).
- **Widths per field instead of per column:** fields in different rows could
  differ, but CSS grid tracks are shared per column; it would need a flex layout
  per row and give up the grid.
- **Dividers between rows too:** not asked for; heights are tied to the 16-row
  minimum and the open-form reserve (`extras`), which would then need limits per
  row. Can follow on the same pattern.
- **Keep widths for the session only:** simpler, but the grid itself survives a
  restart, and widths that reset would surprise.
