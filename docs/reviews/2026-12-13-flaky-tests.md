# Review: two flaky tests (2026-12-13)

Branch `fix/flaky-tests`. Reviewer: Codex (`codex exec -s read-only`) on the diff against
`origin/main` (614a3b0). Test-only change; no production code touched.

## Flake a – `sessions.test.ts` "refuses new work once 100 tasks wait"

Seen on `windows-latest` (PR #75, run 47840502020, job 146702580254): `expected "vi.fn()" to
be called at least once` after 1414 ms, at the `vi.waitFor(() =>
expect(deps.allocatePort).toHaveBeenCalled())` line.

**Cause, not proven:** the test waited at most 1000 ms (`vi.waitFor` default) for
`allocatePort`, which `createSessionNow` calls only after a real `git worktree add` and
`addExcludes` (`sessions.ts`). The message means `allocatePort` was not called within that
second: either git took longer, or `createSession` failed before it (a git error), which the
old test hid behind the wait. 1414 ms fits `addProject` (about 300 ms there) plus 1 s. A
temporary branch on `windows-latest` (deleted) measured `createSession` to `allocatePort` with
the original test: 83–185 ms in 10 parallel runs of `bays/agents/src/main`, 175–207 ms in 5
full `pnpm test` runs with coverage as in the failing job – so a time-out needs a spike of
more than 5 ×. Neither run reproduced the flake: original 0 of 40 alone, 0 of 10 and 0 of 5
under load; fixed the same.

**Reproduction (local, standing in for a slow git):** a `git` on `PATH` that sleeps 0.4 s
before the real one: 5 of 5 runs failed with the same message. Plain local runs: 0 of 30
under CPU load (24 × `yes`), 0 of 20 idle.

**Fix:** the port promise exists before `createSession` runs; `serial` counts the task at
once, so the test needs no wait and does not depend on how long git takes. A git error now
fails the test with its own message (`await first`). With the slow `git`: 0 of 5 failed;
idle 0 of 20.

## Flake b – "Not connected"

`apps/server/src/connections.test.ts` "pairs with a server set up over ssh …" failed once
under full-suite load with `Not connected`.

**Cause:** the file's `until` helper returned silently after 200 × 10 ms. After the server
comes back on another port, the reconnect reads `listen.json` over (fake) ssh and opens a
tunnel – two process starts plus the WebSocket handshake. Instrumented under CPU load the
reconnect took 3128–3287 ms (three runs), idle about 900 ms. Past 2 s `until` fell through
and the next `invoke` threw `Not connected: <id>`.

**Reproduction:** `fake-ssh.mjs` slowed by 300 ms per start (`--require` hook): before the
fix 4 of 6 runs failed with `Not connected` at `connections.test.ts:575` (1 more hit the
20 s test timeout); after it 0 of 6.

**Fix:** `until` is `vi.waitFor` (15 s, below the 20 s test timeout) and fails if the
condition never holds; all 21 callers wait for a state that must come.

**Limit:** the test makes about ten ssh round trips. Under heavy load (12 × `yes` plus three
parallel runs, about 4 × slower) it takes over 20 s and hits the test timeout, before and
after the fix (before: 5 timeouts and 2 `Not connected` of 9; after: 9 timeouts, 0 `Not
connected`). A full local `pnpm test` on this machine at a load average of 41–59 (other
work, not this branch) failed this test, `store.test.ts` "17: … stay linear" (2163 ms
against 2000) and `check-proxy-addon.test.ts` the same way. Not changed here.

**E2E `server.spec.ts:56`:** not the same cause. `--repeat-each=15` under CPU load: 2 of 15
failed, both on `app.close()` (spec lines 165 and 185) hanging until the 60 s timeout; 7 of 7
passed without load (one more run timed out while Electron was downloaded). The `bay:invoke`
"Not connected" lines in `main-process.log` appear at quit, after `Host.stop()` closed the
server connections while a remote bay view still called it – logged, not what failed the
test (STATUS, `local-server.spec.ts:307`). Why `app.close()` hangs is **not known**; no
change to the spec.

## Codex findings

| #   | Sev.              | Finding                                                                                                     | Verdict                                                                                                               | Handling           |
| --- | ----------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------ |
| 1   | P2 (pre-existing) | The 99 waiting `removeProject` calls swallowed their rejections, so the test also passed with a limit of 99 | Confirmed: with `MAX_QUEUED = 99` the old test passed; without the `.catch` it fails with "Agent-Bay ist ausgelastet" | Fixed: no `.catch` |
| 2   | Note              | `until` now also retries a throwing predicate, and 15 s per call can still meet the 20 s test timeout       | Correct; no caller throws on purpose, and the test timeout stays the outer bound                                      | None               |

Codex confirmed both causes against the code (git before `allocatePort`, `vi.waitFor` default
1000 ms; ssh lookup, tunnel and handshake before the reconnect), that `release` is assigned
synchronously (no hang) and that none of the 21 `until` callers relied on falling through. It
ran no suite (sandbox).
