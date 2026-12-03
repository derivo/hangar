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
