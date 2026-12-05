# Review: export, pass-through and CA renewal of the proxy bay (2026-12-03)

Reviewer: Codex (`codex exec -s read-only`), on the diff `origin/main...HEAD` of
`feat/proxy-export-passthrough-ca` (commit 3327a71). Scope: `docs/roadmap.md`, "Proxy bay",
step 6 and ADR 0049; focus on CA private key handling and file modes, renewal races,
`ignore_hosts` escaping and anchoring, HAR redaction and secrets in exported bodies. Codex
reproduced its findings with the real `MitmEngine` and a controlled child process. Every
finding was checked against the code; each accepted one was reproduced by a test that failed
before the fix (named "review 2026-12-03").

| #   | Sev. | Finding                                                                                                                                                                                                                   | Verdict                                                                                                                        | Change                                                                                                                                                                         |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | P2   | A `proxy.env` call already running when a renewal starts is built again after it; when the session ended meanwhile, the retry binds a new port that no end handler unbinds                                                | Confirmed. Not the case accepted in ADR 0049 (a call whose handler starts only after the end): this one started before the end | The bay counts ends per session key; a retry after an end fails with `Session ended` and binds nothing. `index.test.ts` "does not bind again for a session that ended …"       |
| 2   | P2   | `ignore()` (and `setCapture()`) during a start in progress only update the engine's memory: the start already sent the old value, so mitmdump keeps `ignore_hosts=[]` (or a removed pass-through) though the UI confirmed | Confirmed; `setCapture` had the same gap since step 4, fixed in the same place                                                 | Both wait for a start in progress, then send the current value to the running mitmdump. `engine.test.ts` "sends pass-through and capture changes made while the engine starts" |
| 3   | P2   | IPv6 CONNECT rows (`2001:db8::1:8443`) get the HAR URL `https://2001:db8::1:8443`, which does not parse                                                                                                                   | Confirmed                                                                                                                      | The host of a CONNECT row goes in brackets when it holds a colon: `https://[2001:db8::1]:8443`. `index.test.ts` "exports …"                                                    |

Codex reported no other findings; it did not run the dialogs, keyboard or axe checks (read-only
session; those are in `e2e/proxy-ca.spec.ts`).

## Second pass (fixes of the first)

Codex again with `-s read-only`, on the uncommitted fixes above, focused on their correctness
and again on CA/TLS handling and secrets. It found fixes 2 and 3 sound and one gap in fix 1,
confirmed and fixed test-first:

| #   | Sev. | Finding                                                                                                                                                     | Change                                                                                                                                                          |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4   | P2   | Fix 1 checked the end only on a retry: a call that waits for a renewal at its first pass and whose session ends meanwhile still binds a port nobody unbinds | The end is checked after every wait, also the first. `index.test.ts` "does not bind for a session that ended while its call waited for a renewal (second pass)" |

No third pass: fix 4 removes a condition and is covered by its test.

## CI failure after merging main (2026-12-05)

After merging `main` (#64–#67), `proxy-ca.spec.ts` failed 3 of 3 attempts on one CI macOS job
(run 47515536417) and passed on the parallel job of the same commit. Stuck at the "restarted
shell" step: the session stayed without a shell. Reproduced locally under CPU load (8 × `yes`):
1 of 10 runs failed.

Diagnostics added: `HANGAR_DEBUG` logs shell starts in the agent bay and `proxy.env` answers and
CA renewals in the proxy bay; the E2E fixture `mainLog` keeps the main process output of a
failed attempt as `main-process.log`. The next local failure showed `proxy.env` answering with
the new CA generation in 64 ms and the new shell exiting (code 0) 13 ms after the spawn.

Cause: #65 writes keys typed while a watched shell waits for `proxy.env` into the pty at the
spawn. The test types Ctrl+C and a command meanwhile; a `\x03` written before `/bin/sh` set up
its signal handling sends SIGINT to the fresh process. Checked with node-pty alone under load:
early `\x03ls` killed 1 of 100 shells (`exitCode 0, signal 2`), plain input 0 of 100. Before the
merge such input was dropped, so this branch did not hit it.

Fix (test-first, `sessions.test.ts` "holds the keys until the new shell first prints …",
"gives the held keys to a shell silent for 500 ms …", "drops the held keys when the new shell
ends before it printed"): the held keys go in once the shell first prints, at the latest after
`HELD_INPUT_MS` (500 ms); input meanwhile queues behind them; a shell ending first drops them.

The assertion `proxy-ca.spec.ts:185` (the "restart to trust" hint disappears) is kept: the hint
also disappears while a restarted shell waits (`watchActive` needs a running shell), but `:185`
runs only after `:183` fetched through the new shell, so there it means the new CA was answered.

Codex (`-s read-only`) on this diff:

| #   | Sev. | Finding                                                                       | Change                                                                                                     |
| --- | ---- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 5   | P2   | `main-process.log` misses output written before `_electron.launch()` resolves | Accepted as a limit (no process handle earlier; the diagnostics needed come after the start), code comment |

No other findings (input order, restart/stop/timer races, unwatched path, secrets in the logs).
