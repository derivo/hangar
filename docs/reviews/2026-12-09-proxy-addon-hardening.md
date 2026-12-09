# Review: proxy bay hardening, plan A (2026-12-09)

Scope: roadmap step 8, plan A – findings #2, #3, #5, #6, #9, #16, #17 of
`docs/reviews/2026-12-06-proxy-final-review.md`. Changed: `bays/proxy/src/addon/hangar_proxy.py`,
`bays/proxy/src/main/protocol.ts`, tests in `engine.integration.test.ts` ("addon hardening with
a real mitmdump", mitmdump 12.3.1) and `protocol.test.ts`, docs.

## Fixes (each test failed before its fix)

| #   | Fix                                                                                                                                                                       | Test                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 2   | `_buffered`: payload bytes plus 256 per fragment, finished fragments added once (no sum over all per event)                                                               | "ends a WebSocket message of many empty fragments with 1009 (#2)" (70 000 empty fragments)                       |
| 3   | Decided: HTTP/2 and 3 requests without `Content-Length` are streamed whatever the method; mitmproxy streams only an open body, so a GET without one is unchanged          | "streams an HTTP/2 GET body without a length instead of buffering it (#3)"                                       |
| 5   | `listen` drops mode and credentials on any failed settle, the timeout included                                                                                            | "rolls back a listener whose bind does not settle (#5)" (`HANGAR_PROXY_SETTLE_S=0`)                              |
| 6   | Bay: at most 1 000 commands awaiting a reply (`protocol.ts`). Addon: at most 1 000 running (`BoundedSemaphore`), more get an error reply                                  | "bounds commands awaiting a reply, not only queued ones (#6)"; "bounds the commands the addon runs at once (#6)" |
| 9   | `error` sends `flow.done` with the counted bytes after `flow.error` (not for WebSockets: `websocket_end`); `send_done` sends once per flow                                | "ends a failed flow once with its byte counts (#9)"                                                              |
| 16  | `redact_url` also for `Location`, `Content-Location`, `Referer`; relative URLs, fragment parameters                                                                       | "redacts URLs in Location, Content-Location and Referer (#16)"                                                   |
| 17  | `flow.error` carries a category (`Connection killed`, `Client disconnected`, `Server disconnected`, `Body too large`, `Connection failed`, `TLS error`, `Protocol error`) | "sends a category, never protocol text, as the error of a failed flow (#17)"                                     |

## Codex pass

Reviewer: Codex (`codex exec -s read-only`) on the branch diff against `origin/main`. It ran
isolated probes against mitmproxy 12.3.1 and `origin/main`, not the integration suite (read-only
sandbox).

| #   | Sev. | Finding                                                                                                                                                                  | Verdict                                                                                                                                                         | Handling                                                                                                                                                                |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | P2   | `redact_url` keeps user info of spellings browsers accept: `https:\\u:p@h`, `\\u:p@h`, a tab inside `https://`                                                           | Confirmed with a red test (also `https:u:p@h`)                                                                                                                  | Fixed: tabs and line breaks dropped, user info after any slashes or backslashes or none. "redacts user info in URLs a browser parses leniently (#16, Codex 2026-12-09)" |
| A2  | P2   | #9: a buffered body cut off midway (`Content-Length: 1000`, 500 bytes, close) still ends with `bytesDown: 0`                                                             | Confirmed in code: the bytes are in the HTTP layer's `response_body_buf`, not on the flow, so the addon cannot see them without reaching into mitmproxy's layer | Open (limit noted in `bays/proxy/CLAUDE.md` and CHANGELOG). Streamed and complete directions count                                                                      |
| A3  | P2   | `tls.failed` (and `tunnel`) pass `data.conn.error` unchanged; a broken ClientHello is quoted as hex, so bytes sent instead of a TLS hello reach events, store and export | Confirmed; exists on `origin/main`, outside #17 (which named `flow.error`). The new `docs/mcp.md` sentence claimed every `error` is a category                  | Doc corrected. Open: categorize these too (the TLS text names the untrusted host the pass-through hint relies on, so it needs its own decision)                         |
| A4  | P3   | This record was missing                                                                                                                                                  | Confirmed                                                                                                                                                       | Written                                                                                                                                                                 |

No second Codex pass: A1 is covered by its test; A2 to A4 change no code.
