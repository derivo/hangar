# Review: sessions through the proxy (2026-11-30)

Reviewer: Codex (`codex exec -s read-only`), on the diff `origin/main...HEAD` of
`feat/proxy-sessions` (commit 729bc79). Scope: bugs against `docs/roadmap.md`, "Proxy bay",
step 3, and ADR 0049; security of the proxy credentials, the origin keys of `proxy.env` and
the override of the environment; the agent bay UI. Every finding was checked against the
code and reproduced by a test that failed before the fix.

| #   | Sev. | Finding                                                                                                                                                                                                                              | Checked                                                                                           | Change                                                                                                                                                                                                                                                                                                                                        |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | P1   | Windows: inherited spellings such as `Https_Proxy`, `No_Proxy` or `git_config_count` stay next to the proxy values; Windows names ignore case, so which value a process sees is not fixed; the Git append ignores a lower-case count | Confirmed in the built environment (the overrides compared names exactly); native Windows not run | `withProxy(env, answer, platform)` in `sessions.ts`: on Windows every spelling of an answer name (and of `GIT_CONFIG_COUNT` when `gitConfig` is set) is dropped before the answer applies; the count is read in any spelling. Unit tests "withProxy (ADR 0049)"                                                                               |
| 2   | P2   | A cached binding answers although the engine failed since: the shell starts with variables of a proxy that is not there                                                                                                              | Confirmed: a repeated `proxy.env` returned the cached port without asking the engine              | A cached port is bound again when the engine is not `running` (`listen` with the same port and password restarts the engine or fails with its reason). Test "binds a cached port again when the engine is not running, and fails with its reason"                                                                                             |
| 3   | P2   | A watched session closed while its passwords are resolved still calls `proxy.env`; the listener bound afterwards gets no end event                                                                                                   | Confirmed: the check whether the start is still current ran only after both answers               | The agent bay checks it before calling `proxy.env`. Test "asks the proxy bay nothing for a session closed while its passwords were resolved". A smaller window remains (the session closes between the bus dispatch and the handler); accepted: the result is a loopback port with a password no process holds, removed when the engine stops |
| 4   | P2   | Two sessions binding at the same time can be handed the same port; the second `listen` replaces the password of the first                                                                                                            | Confirmed with a controlled `pickPort`: nothing reserved a port while it was binding              | Ports bound, binding or unbinding are kept in a set and skipped. Test "never hands one port to two sessions binding at the same time"                                                                                                                                                                                                         |
| 5   | P2   | A `session.info` answer that arrives after `end()` sets `ended` back to false; an end before the first answer is lost                                                                                                                | Confirmed                                                                                         | `Sessions` keeps ended keys in a set; a late answer keeps `ended`. Test "keeps an end that comes while the agent bay is still answering, also before the first answer"                                                                                                                                                                        |
| 6   | P3   | The 60 s before a freed port is reused start when the unbind starts, not when it ends                                                                                                                                                | Confirmed                                                                                         | The time is taken when `unlisten` settled; until then the port counts as taken. Test "unbinds an ended session and does not reuse its port within 60 s" (unbind that takes 2 s)                                                                                                                                                               |

## Checked without finding

- Who gets credentials: only `dev.hangar.agents` as bay caller or as local-server caller
  without a session; other bays and agent sessions are refused. Bay and local server get
  separate keys, and the keys of `onAgentSessionEnded` match.
- Leaks: the generated passwords are not in `state.json`, the UI state or the logs. A
  command in the shell that prints `$HTTPS_PROXY` lands in the scrollback like any other
  output; that is the session's own value (not changed).
- Environment and restart: exact upper and lower case proxy variables are overridden;
  `GIT_CONFIG_*` entries are kept and not appended twice on a restart; an outdated
  `proxy.env` answer starts no shell.
- Agent bay UI: `aria-disabled` checkbox and `menuitemcheckbox` (click and keyboard
  blocked when disabled, switching off works, arrow navigation).

## Second pass (fixes of the first)

Codex again with `-s read-only`, on the uncommitted fixes above. Fixes 3–6 held. Three
findings, each confirmed and fixed test-first:

| #   | Sev. | Finding                                                                                                                                                                                                                 | Change                                                                                                                                                                                                                                                                                      |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7   | P2   | Fix 1 incomplete: `withProxy` took the first spelling of `GIT_CONFIG_COUNT` and kept other spellings of the `GIT_CONFIG_KEY_n`/`VALUE_n` it wrote, so inherited and new Git entries could collide on Windows            | The count comes from the last spelling (the session's values come after the process's, as Windows keeps the last), and every spelling of a name the answer writes is dropped first. Test "counts from the last spelling of GIT_CONFIG_COUNT and replaces other spellings of what it writes" |
| 8   | P2   | Fix 2 incomplete: `running` does not mean the session's listener exists; the engine drops a listener it cannot bind again after a restart and still reports `running`                                                   | A cached port is bound again at every `proxy.env` call; for a bound port that is a no-op in the addon (`listen` only settles an existing mode). Test "binds a cached port again at every call, and fails with the reason of the engine"                                                     |
| 9   | P2   | New with fix 2: a session that ends while its port is bound again gets `unlisten` before that `listen` finishes, so the engine keeps (and restores on its next restart) a listener with the ended session's credentials | The end waits for every bind of that key still running before `unlisten`. Test "unbinds an ended session only after a bind still running for it"                                                                                                                                            |

## Third pass (findings 7–9)

Codex, narrow pass on the fixes of 7–9: 7 and 8 held. One finding, confirmed and fixed
test-first:

| #   | Sev. | Finding                                                                                                                                                                                                                                                            | Change                                                                                                                                                                              |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10  | P2   | Fix 9 incomplete: a repeated call that still waits for the first bind registers its bind again only after that wait, so an end in between does not wait for it and the engine keeps a listener with the ended session's credentials (`listen → listen → unlisten`) | The bind again is chained to the first bind and registered before any `await`, so an end always waits for it. Test "also waits for a bind again that still waits for the first one" |

A last narrow check confirmed that fix 10 holds. What remains is the window accepted
under finding 3: a `proxy.env` call whose handler runs only after the session's end was
handled binds a new port nobody unbinds. Refusing ended keys would close it, but would
also refuse a session the agent bay unregisters and later starts again (a restored shell
that failed to start); the leftover is a loopback port with a password no process holds,
gone when the engine stops.

## Decisions (2026-12-01)

- The residual window above is accepted by the person and recorded as a known risk in the
  threat model of ADR 0049.
- `proxy.status` now answers in the shape of the roadmap, `{ engine: 'running' | 'missing'
| 'failed', version?, reason? }`, instead of the shape of step 2.

## Fourth pass (`proxy.status` in the roadmap shape)

Codex, `-s read-only`, on the uncommitted delta. The mapping held (`stopped` with
`mitmdump` found, `starting` and `running` give `running`; `restarting` and `failed` give
`failed`; `stopped` without `mitmdump` gives `missing`), and no caller or document reads the
old shape any more.

| #   | Sev. | Finding                                                                                                                                                                       | Change                                                                                                                                                                       |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 11  | P2   | `restarting` now blocks switching on, but the agent bay asked again only on mount and window focus: after the automatic restart the switch stays blocked until the next focus | Confirmed. `App.tsx` asks every 5 s while switching on is blocked. Test "asks again every 5 s while switching on is blocked, so a restarted engine unblocks it" (red before) |
| 12  | P3   | The UI test covered neither `failed` nor an answer without `reason`                                                                                                           | Confirmed; the new test answers `{ engine: 'failed' }` and checks the fallback text "Einschalten nicht möglich: failed"                                                      |
