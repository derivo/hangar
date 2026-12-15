# Review: grid reserves open forms, first shell size (2026-12-13)

Reviewer: Codex (`codex exec -s read-only`), one round, on the uncommitted diff of
`fix/agents-grid-limits` against `origin/main`. Scope: the two known limits of the agent bay
from `docs/reviews/2026-12-06-agents-grid-collapsed-header.md` (finding 1: open forms and
handover text do not count toward the grid margin) and `bays/agents/CLAUDE.md` (the shell
starts at 100 × 30 until the first resize). Codex ran the affected unit suites (112 passed,
1 skipped) and reproduced findings 1 and 2 in memory; it did not run the E2E tests. The
findings were checked against the code.

| #   | Sev. | Finding                                                                                                                                                                          | Verdict                                                                                                                                                                                                                                                | Change                                                                                                                                                      |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | P2   | A start that fails (password, proxy) while the session waits for its size clears the wait but publishes no new state; the UI ignores `session.exit` and keeps showing it running | Correct: before the change `running` was already `false` during such a start, so nothing had to be published; the wait made it `true`                                                                                                                  | `startShell` calls `changed()` after the failure; `sessions.test.ts` "does not show a new UI session as starting once its password failed" checks the state |
| 2   | P2   | A restart during the size wait leaves the old wait (`Live.sized`) and its timer; a restarted shell that ends at once still shows as running until the timer                      | Correct (`stopShell` returns without a pty, the new start does not wait)                                                                                                                                                                               | `startShell` ends the wait of the start before (`live.sized?.()` after counting the start); test "ends the size wait of a new UI session on a restart"      |
| 3   | P3   | The unit test covers one session with manual measurements; the maximum over several sessions, the tallest content changing, undock and wrapping at narrower width are not tested | Partly: undock is in the unit test, wrapping is handled by the E2E (`toPass` sets the field from the measured minimum again). The maximum is one `Math.max` over the docked sessions of the grid; a two-session E2E would add a minute for little gain | None; kept as is                                                                                                                                            |
| 4   | P3   | `docs/STATUS.md` names this review file, which did not exist yet                                                                                                                 | Correct at review time: the record is written after the review                                                                                                                                                                                         | This file                                                                                                                                                   |

Found by the full E2E run before this record, not by the review: `browser.spec.ts` failed
with `Cannot read properties of null (reading 'getBoundingClientRect')` in the agent bay. A
`ResizeObserver` callback queued before a pane unmounted read the already detached refs.
`SessionPane` now takes header, console and pane at the effect's start and skips the
measurement once the terminal is detached; `Workspace.test.tsx` calls the callback after the
pane went away (failed with the ref version, passes now).

## Not changed

- Restored sessions and handovers still start at 100 × 30 until a resize: no terminal waits
  for them when they start.
- `e2e/grid.spec.ts` still sees exactly one size sent per new session, not zero: the first
  `resize` of the terminal is what starts the shell, so it is still sent once; the new
  assertion checks that the shell start has that same size.

## Verification

- Red first: `grid.spec.ts` "open forms above the terminal count …" (minimum stayed 552),
  "a new session starts its shell in the size of its field" (no start in the sent size) and
  `handover.spec.ts` (minimum 552, expected at least 629) failed without the fix; the new
  `sessions.test.ts` and `Workspace.test.tsx` cases likewise.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (1864 passed, 4 skipped) green.
- `pnpm test:e2e` (local, macOS): 84 passed, 2 skipped, 1 failed: `grid.spec.ts:36` timed out
  in `app.close()` after its restart while lint and typecheck ran in parallel; afterwards
  5 of 5 with `--repeat-each 5`.
