# Review: column dividers in the agent bay grid (2026-12-15)

Reviewer: Codex (`codex exec -s read-only`), one round, on the staged diff of
`feat/agents-pane-splitter` against `origin/main` (ADR 0053). Scope: drag and keyboard
handling of the divider, width math against `minmax(floor, <w>fr)`, ARIA values,
persistence, interplay with `layout()`/`capacity()` and the own window, test assumptions.
Codex did not run tests. The finding was checked against the code.

| #   | Sev.   | Finding                                                                                                                                                                                                                       | Verdict                                                                                                                                                                                                                                                                                                          | Change                                                                                                                                                                                                                                                                                                 |
| --- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Medium | `Workspace.tsx` computes the column widths from the weights alone, while CSS clamps each column to `floor.width`; in a narrow window the real tracks differ, so the divider's drag origin and `aria-valuenow/min/max` are off | Correct: with stored unequal weights (say 3 : 1) and a window made smaller, the narrow column reaches the floor first; CSS gives it the floor and the rest to the others (750/250 computed, 700/300 laid out at 1000 px and a 300 px floor), and a drag started from the computed width jumped by the difference | `columnWidths(weights, space, floor)` follows the CSS rule: a column whose share is below the floor gets the floor, the others share the rest, repeated until none is below. `grid.test.ts` "gives a column below the floor the floor …" (added with the fix; the old function returned 750/250 there) |

Codex found pointer capture, commit on `pointerup`, double-click reset, persistence per
column count and the neighbour assertions of the E2E consistent.

## Not changed

- Measuring the tracks from the DOM (`getComputedStyle(grid).gridTemplateColumns`), as
  Codex suggested, would be exact but needs a layout read on every render; the pure function
  gives the same widths and is unit-tested.
- Rows have no dividers (ADR 0053, alternatives).

## Verification

- Red first: the five new `grid.test.ts` cases failed before `grid.ts` had the functions; all
  six tests of `e2e/grid-splitter.spec.ts` failed against the `Workspace.tsx` of `origin/main`
  (no `separator`).
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (1870 passed, 4 skipped; coverage 99.44 % lines,
  96.81 % branches) green after the fix.
- `e2e/grid-splitter.spec.ts` with `--repeat-each=5`: 30 passed.
- `pnpm test:e2e` (local, macOS) after the fix: 91 passed, exit 0; axe WCAG 2.2 AA light and dark
  with the divider focused (`grid-splitter.spec.ts` keyboard test): 0 violations.
