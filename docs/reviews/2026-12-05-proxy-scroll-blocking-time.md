# Review: scroll test logs long tasks instead of asserting none (2026-12-05)

Scope: `apps/desktop/e2e/proxy-ui.spec.ts`, the 5 000-row scroll step of the proxy bay
(ADR 0049, step 5). Test only; the list is unchanged. Supersedes the decision "long tasks
instead of frame times" in [2026-12-02-proxy-ui.md](2026-12-02-proxy-ui.md).

## Decision

The assertion `expect(longTasks, 'long tasks while scrolling 5 000 rows (ms)').toEqual([])`
is removed. Long tasks and their Total Blocking Time (TBT, the sum of `duration − 50 ms`
over the long tasks of the scroll) are logged and attached in `frame-times.json`, next to
the frame times (scroll and idle p95). The regression guard is the existing assertion that
fewer than 200 of the 5 000 rows (`tbody tr`) are in the DOM.

## Evidence

TBT per run of the scroll step:

| Build                                       | Where                                   | TBT (ms)                  |
| ------------------------------------------- | --------------------------------------- | ------------------------- |
| Real code                                   | CI, run 47191227288 attempt 1 (3 tries) | 220 / 1 / 5               |
| Real code                                   | CI, run 47188235533                     | 1 / 17 / 48               |
| Real code                                   | Local, 8 runs                           | 0 in 8 of 8               |
| Virtualization switched off (not committed) | Local, 6 runs                           | 62 / 53 / 50 / 46 / 4 / 7 |

No budget separates the two builds: the real list reached 220 ms on CI, the unvirtualized
list stayed at 4–62 ms locally. Switched-off virtualization shows mostly in the frame times
(scroll p95 33–42 ms against 9 ms locally), which are unusable as a budget on the CI macOS
runner since it draws at about 30 Hz (see the 2026-12-02 review). The row count catches a
broken virtualization deterministically.

## Codex

Codex (`codex exec -s read-only`) on the uncommitted diff: no P1–P3 findings. It checked the
TBT sum (only `longtask` entries, 0 without any), that the row-count step still fails a fully
switched-off virtualization, that no code was left unused (observer, idle run, p95 and max
still feed the log) and that the docs match the spec. It noted one limit, confirmed: the
row-count step does not cover a list that is virtual but slow while scrolling; such a
regression shows only in the logged frame times and long tasks. Codex ran no E2E test and
did not confirm the measured numbers.

One more local run of the real code after a fresh `pnpm build`, while Codex ran in parallel:
2 long tasks, max 83 ms, TBT 65 ms, scroll p95 69.7 ms. Load on the machine alone moves the
real list into the range of the unvirtualized one.
