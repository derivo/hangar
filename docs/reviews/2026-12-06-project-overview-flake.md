# Review: flaky project overview test – transient terminal size (2026-12-06)

Scope: `bays/agents/src/ui/styles.css` (`.terminal-host` clips its content),
`bays/agents/src/main/sessions.ts` (`HANGAR_DEBUG` line per resize),
`apps/desktop/e2e/helpers.ts` (`launch({ args })`), `apps/desktop/e2e/grid.spec.ts`
(new test), docs.

## Cause

`project-overview.spec.ts:15` failed its first attempt in 5 of 23 macOS CI runs of
2026-12-05: the terminal showed `echo x > x.txt && echo writ''ten`, then the next
prompt, no `written`. Not lost keys: a temporary pty trace on CI (branch
`diag/overview-flake`, deleted; run 47634278366, 40 repeats with `--retries 0`)
shows the shell received every key and printed `written` in all 40 repeats.

Every new pane sent two sizes, 72 × 19 and then 74 × 20. The test failed exactly
when 74 × 20 reached the shell after the command ran (5 of 5 failures: 9–58 ms
after Enter; 35 of 35 passes: 3–120 ms before it). Readline had drawn the prompt
for 72 columns ("…ru", CR, "unner$"), xterm already had 74 columns and kept it on
one row; readline's redraw for the new size moved one line up, onto `written`.

The first size: xterm starts at 80 × 24 and overflowed the field before the first
fit. With scroll bars that take room (macOS "always", as on the runner) the field
showed scroll bars, and the fit measured its host 2 columns and 1 row too small.
Locally (overlay scroll bars) the first fit was already right, so 60 local repeats
under load (8 and 16 `yes`) never failed. Launched with `-AppleShowScrollBars
Always` and the CI window size the local app sends 72 × 19, 74 × 20 as on CI.

## Fix and evidence

`.terminal-host { overflow: hidden }`: the default size no longer scrolls the field,
so the first fit is the final one.

- New test `grid.spec.ts` ("a new session sends its shell the size of its field
  only"): without the CSS 3 of 3 red (`sizes sent: 72x19, 74x20`), with it 5 of 5
  green.
- CI, same 40 repeats with the fix (run 47635603215): 40 of 40 passed, only 74 × 20
  sent for new panes.
- Local load repeat (8 `yes`, `--repeat-each 20 --retries 0`) of the project overview
  test and the new test: 40 of 40 passed.

## Codex review (gpt-6.1-sol, `codex exec -s read-only`)

- P2 – the test parsed resize lines per stderr chunk; a chunk can end inside a line
  (a size could be cut or missed). Accepted: complete lines only.
- P2 – the test could assert before the second fit's resize arrived. Accepted: it
  waits until the last sent rows equal the terminal's rows, and the red run without
  the fix is recorded above.
- Clipping: with the header or a form leaving less than one cell for the terminal,
  FitAddon still keeps one row, which the host now clips. Accepted as a limit; before,
  that row made the field scroll. Not checked at runtime: 30 × 4 fields with a tall
  header and small undocked windows beyond `grid.spec.ts` and `header-collapse.spec.ts`.
- The shell still starts at 100 × 30 until the first resize (existing). Not changed:
  that redraw comes from a wider width and does not move up; documented in
  `bays/agents/CLAUDE.md`, a field wider than 100 columns is not covered.
