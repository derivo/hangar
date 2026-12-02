# Review: flow store of the proxy bay (2026-12-01)

Reviewer: Codex (`codex exec -s read-only`), on the diff `origin/main...HEAD` of
`feat/proxy-flow-store` (commit 1cc0e0e). Scope: bugs against `docs/roadmap.md`, "Proxy bay",
step 4, and ADR 0049; session and origin scoping of `flow.list`/`flow.get`, redaction,
memory bounds of `store.ts`, secrets in bodies. Every finding was checked against the code;
each accepted one was reproduced by a test that failed before the fix (`store.test.ts`,
"FlowStore after the review").

| #   | Sev. | Finding                                                                                                                                                        | Verdict                                                                                                                                                   | Change                                                                                                                       |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | P1   | Small WebSocket messages bypass the memory budget: only payload bytes count, the message objects do not (60 000 one-byte messages: 60 KB counted, ~11 MB heap) | Confirmed                                                                                                                                                 | Each message (WebSocket and SSE) costs 64 bytes against the byte limit; see 16 for the final form. Test "1, 12"              |
| 2   | P2   | A flow that grows past the byte limit evicts itself, and its later growth stays counted forever                                                                | Confirmed                                                                                                                                                 | `grow()` counts only flows still stored. Test "2"                                                                            |
| 3   | P2   | Error texts are not counted                                                                                                                                    | Confirmed                                                                                                                                                 | `fail()` counts the text. Test "3"                                                                                           |
| 4   | P2   | Counters per session key never shrink with eviction                                                                                                            | Rejected: keys come only from ports bound for agent sessions (one entry per watched session ever started, a few hundred bytes each); `clear` removes them | –                                                                                                                            |
| 5   | P2   | A compressed event stream is split at byte patterns, which corrupts it                                                                                         | Confirmed                                                                                                                                                 | Only `text/event-stream` without `Content-Encoding` (or `identity`) is split; otherwise one body. Test "5"                   |
| 6   | P2   | SSE splitting is quadratic (256 KB of line feeds: ~1.1 s of blocked event loop)                                                                                | Confirmed (904 ms in the test before the fix)                                                                                                             | One latin1 conversion per chunk and a global regular expression. Test "6" (below 300 ms)                                     |
| 7   | P2   | A flow open across a pause counts the paused bytes at its end                                                                                                  | Confirmed                                                                                                                                                 | Flows open at a pause are marked; their end counts only the bytes that arrived. Test "7"                                     |
| 8   | P2   | An open flow that is evicted loses its bytes and errors (counted only at its end)                                                                              | Confirmed                                                                                                                                                 | Evicted open flows stay as small orphans (key, counted error, bytes seen; at most 10 000) until their end or error. Test "8" |
| 9   | P2   | A stream cut at the addon's 1 MB limit can look complete                                                                                                       | Confirmed                                                                                                                                                 | At `flow.done`, more bytes than arrived mark the direction `truncated`. Test "9"                                             |
| 10  | P2   | CR alone is a valid SSE line end and was not split                                                                                                             | Confirmed                                                                                                                                                 | Line ends CRLF, CR or LF; a CR at the end of the data waits for the next chunk (half a CRLF). Test "10"                      |
| 11  | P3   | The 100 000 character budget can cut a surrogate pair, so `utf8` data is not well formed                                                                       | Confirmed                                                                                                                                                 | The cut drops a trailing high surrogate. Test "11"                                                                           |
| 12  | P3   | Empty WebSocket messages disappear (introduced with the fix for unbounded message lists)                                                                       | Confirmed                                                                                                                                                 | Empty messages are kept; a message is dropped only when nothing of it fits or the flow holds 10 000. Test "1, 12"            |

## Second pass (fixes of the first)

Codex again with `-s read-only`, on the uncommitted fixes above. Five findings, each confirmed
and fixed test-first; fix 1 changed on the way (finding 16).

| #   | Sev. | Finding                                                                                                                  | Change                                                                                                                                                                                                                               |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 13  | P2   | Fix 7 incomplete: an orphan (fix 8) open at a pause still counted the paused bytes                                       | A pause marks the orphans too. Test "13, 14"                                                                                                                                                                                         |
| 14  | P2   | An orphan kept the bytes seen at its eviction, so bytes after it were missing at its end                                 | Orphans add the bytes of later chunks, messages and response bodies. Test "13, 14"                                                                                                                                                   |
| 15  | P2   | An HTTP error response whose headers evict the flow is counted again at a later `flow.error`                             | The error is counted before anything grows the flow, and `fail()` counts before it adds the error text. Test "15"                                                                                                                    |
| 16  | P2   | With fix 1 a chunk that fills the 1 MB lost even its first small event: the chunk took the limit before the event's cost | Message cost no longer counts against the 1 MB per direction (only against the byte limit); instead a flow keeps at most 10 000 messages, more mark the direction truncated. SSE bytes count once, when the chunk arrives. Test "16" |
| 17  | P2   | Fix 6 incomplete: many small chunks without an event end were still quadratic (65 536 one-byte chunks: ~780 ms)          | The unfinished event is kept as a latin1 string and each chunk is searched only from where the last search ended (minus 3 characters, the longest end that could span the border). Test "17" (below 400 ms)                          |

## Third pass (findings 13–17)

Codex, narrow pass on the fixes of 13–17: 13, 15 and 16 held, and its probe of about one
million SSE chunk-border cases found no missed or doubled event end. Two findings, confirmed
and fixed test-first:

| #   | Sev. | Finding                                                                                                                | Change                                                                                                                                                                                                           |
| --- | ---- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 18  | P2   | Fix 14 incomplete: when a response evicts its own flow, the orphan misses the body of that same response               | After each event an orphan of the flow takes the flow's byte counts. Test "18"                                                                                                                                   |
| 19  | P2   | Fix 17 incomplete: joining the pending string per chunk is still quadratic over one-byte chunks (262 144 chunks: ~5 s) | Chunks without an event end are only searched with the 3 characters before them and kept in a list; the list is joined once when an event ends. Test "17" with 262 144 chunks (4.9 s before, below 2 s required) |

## Fourth pass (findings 18 and 19)

Codex, narrow pass: 19 held (again about one million chunk-border cases against an independent
parser, also interleaved one-byte chunks of two flows). One finding, confirmed and fixed
test-first:

| #   | Sev. | Finding                                                                                                              | Change                                                                |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 20  | P2   | Fix 18 incomplete: a request body that evicts its own flow skips the orphan update (early return for `flow.request`) | The new flow's orphan is updated after the request as well. Test "20" |

Fix 20 (one call in `start()`) is checked in the fifth pass below.

## No finding

Codex was asked for concrete bugs only and reported none on these points of its scope:

- Scoping: `flow.list`/`flow.get` accept only sessions of `dev.hangar.agents` (directly or
  through the local server), keyed `<origin>/<session id>` as `proxy.env`; flows carry the key
  of their listener port, which is set when the port is bound and removed after the unbind, and
  a freed port is not handed out for 60 s.
- Redaction: agents get the same `detail()` as the UI; URLs and headers are redacted by the
  addon before they reach the store; bodies are not redacted, which the tool descriptions say.

## Decisions (2026-12-01)

- Rules are separated by `;` as well as by line breaks (the settings field has one line):
  confirmed.
- An invalid rule is skipped and named in `state.settingErrors`; the valid rules stay active.
  The default rules apply only when the setting is empty or no rule is valid (before: any
  invalid rule replaced all custom rules with the defaults). Tests "parses one rule per line or
  per `;`; an invalid one is named and skipped", "takes the default rules when the setting is
  empty or no rule is valid" and "applies the limits and rules of the settings; names invalid
  ones" (red before the change).

## Fifth pass (rule change and fix 20)

Codex, `-s read-only`, on the uncommitted rule change and on fix 20 of the last commit: no
finding. It ran the store tests and 84 more eviction and pause cases in its own script
without failures and found the changed documentation in line with the code.
