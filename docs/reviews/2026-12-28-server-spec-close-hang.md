# Review: `server.spec.ts` close "hang" (2026-12-28)

Scope: `apps/desktop/e2e/server.spec.ts`, test "pairs with a server and works with
its agent bay as if it ran here (ADR 0019)"; `Host.stop()` in
`apps/desktop/src/main/host.ts`.

Reviewer: Codex (`codex exec -s read-only`).

## Failure

`docs/reviews/2026-12-13-flaky-tests.md`: under CPU load 2 of 15 runs timed out
(60 s) in `app.close()`; cause unknown.

## Measurement

Temporary logging (removed before the commit) wrote timestamps from the main
process (`before-quit`, after `Host.stop()`, after `workspaces.close()`, after
`core.close()`, `will-quit`, `quit`) and from the test (before `app.close()`,
the child's `exit` and `close`), plus a process list and `/usr/bin/sample` of the
main process 3 s into a close.

- Load: 12 × `yes` plus `--workers=3`. Sequential runs with 12 × `yes` closed in
  under 1 s (0 of 55 failed, one run took 59.2 s).
- The app's own quit path, `before-quit` to `quit`, took under 0.1 s in every
  run. The time went by between `quit` and the process `exit`: 0.3–30 s.
- 3 s into a slow close the renderers were gone and two `Electron Helper`
  processes (not renderers) were still running. The main thread spent most samples
  in a `usleep` loop, which fits Chromium waiting for child processes to exit.
  Electron Framework has no symbols, so the frame names are not reliable.
- Control: a spec that only launches the app with an empty sidebar, waits 3 s
  and closes it took 0.5–15.7 s per `app.close()` under the same load (24 runs).
  The slow close is Electron's own shutdown under CPU starvation, not a hang in
  Hangar.
- The test runs the app twice. With two closes of up to 30 s each plus the test
  body, 60 s was not enough: 1 of 48 failed under this load (two series of 24),
  with a test timeout.

The failing run also showed three page errors, `Error invoking remote method
'bay:invoke': Error: Not connected`, from the server's agent bay at quit.
`Host.stop()` closed the server connections while server bay views were still
alive (also noted for `local-server.spec.ts:307` in STATUS). The longer the
shutdown, the likelier a call from such a page falls into that gap.

## Change

- `Host.stop()` closes the views of server bays (`remotes`) before
  `servers.closeAll()`. View state is saved before, so selection and bay windows
  are kept. Unit test "closes the views of server bays before their connections,
  so none calls a closed one" (`host.test.ts`): `closeAll` checks that the view's
  `webContents.close` was already called. Red before the change ("expected
  vi.fn() to be called at least once"), green after.
- The test gets `test.setTimeout(120_000)`, with a comment on why, as other
  specs that run more than one app do (`workspaces.spec.ts`, `inbox.spec.ts`).

After: 24 of 24 passed under the same load (26–56 s each).

## Codex findings

None. Codex confirmed the ordering, that the view state is saved first, that
closing local-server bays (also `remotes`) is consistent, and that the unit test
proves the ordering. Note: `runtime.deactivate()` of local bays could still
delay a quit. That is outside this test, which runs no local bays; the
measurement above showed `Host.stop()` under 0.1 s.

## Gates

- `pnpm lint`, `pnpm typecheck`: exit 0.
- `pnpm test`: exit 0, 118 files, 1882 passed, 4 skipped; lines 99.42 %,
  branches 96.84 %.
- E2E, the test alone under load (12 × `yes`, `--repeat-each=24 --workers=3`):
  24 passed. The whole `e2e/server.spec.ts` without load: 4 passed.
