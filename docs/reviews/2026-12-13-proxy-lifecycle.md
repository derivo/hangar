# Review: proxy bay, step 8 plan C – lifecycle (2026-12-13)

Reviewer: Codex (`codex exec -s read-only`) on the uncommitted diff of `fix/proxy-lifecycle`
against `origin/main` 9540dea. Scope: finding 13 of `docs/reviews/2026-12-06-proxy-final-review.md`
– a CA renewal running at `deactivate` restarted the engine afterwards, and a cached
`proxy.env` rebind waiting for it bound again (`bays/proxy/src/main/index.ts`, tests in
`index.test.ts`). Codex probed the bay with the real engine and protocol code and a simulated
process in memory; its sandbox could not run Vitest.

The fix: `deactivate` raises the activation generation, waits for a running renewal, the last
settings restart and cached rebinds (`busy()`), then stops the engine. The cached rebind in
`answerEnv`, the restart of `renewCa` and the settings restart check the generation in the same
tick as their `listen` or `restart`, so none of them starts the engine once `deactivate` began.

Every finding was checked against the code.

## First pass

| #   | Sev. | Finding                                                                                                                                                                             | Verdict                                                                                                                            | Handling                                                                                                                                                                                         |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | P2   | A restart for changed engine settings (`mitmdumpPath`, `upstreamCaFile`) survives `deactivate`: both wait for the same stop, then `restart()` starts mitmdump again (on `main` too) | Confirmed: the same race as finding 13 on a third path; `restart()` is `stop()` then `start()` and the settings path was untracked | Fixed: the last settings restart is part of `busy()`, and a change after `deactivate` restarts nothing. `index.test.ts` "stops the engine only after a settings restart running at deactivate …" |

Codex also confirmed: a renewal at `deactivate` no longer leaves a process; cached and new
`proxy.env` calls waiting for it fail with `Proxy bay stopped`; the engine's backoff restart
does not fire after `deactivate`; no circular wait. The two first tests fail without the fix.

## Second pass (the fix above)

Codex: none. Checked two settings changes in a row, a renewal and a settings change together,
a re-activation right after `deactivate`, and whether `deactivate` can hang.

Each of the three tests failed against the `index.ts` of `origin/main` (checked by stashing the
fix). `deactivate` may now wait as long as a restart takes (mitmdump's start is bounded by 20 s,
a stop by its kill timer, a rebind by the 5 s command timeout).
