# Review: the whole proxy bay, final pass of step 7 (2026-12-06)

Reviewer: Codex (`codex exec -s read-only`, codex-cli 0.160.1) on `origin/main` 75b3aa6 (steps
2–6 of ADR 0049, PRs #43, #50, #60, #61, #63, #66, #68). Scope: everything under `bays/proxy`
and the proxy integration outside it (agent bay `sessions.ts`, `index.ts`, `functions.ts` and
the watch toggle in its UI, `packages/host` `onBaysStarted`, `IN_SERVER` and the data move in
the desktop and server, the addon checks and the Linux server packaging). First pass: whole
feature, correctness against ADR 0049 and the roadmap. Second pass: security (CA keys,
credentials, TLS and pass-through, redaction, loopback listeners) plus the fixes of the first
pass. Codex reproduced its findings with isolated Node, Python and jsdom probes; it ran no full
suite, no E2E and nothing on Windows.

Every finding was checked against the code. Small confirmed bugs were fixed test-first (a test
named "review 2026-12-06" that failed before the fix). Confirmed findings that need more than a
handful of lines, or tests against a real mitmdump, are **open** and grouped into proposed plans
below; they are not fixed in this step.

## First pass

| #   | Sev. | Finding                                                                                                                                                        | Verdict                                                                                                                                                      | Handling                                                                                                                                                                 |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | P2   | "Copy as curl" quotes for POSIX shells only (`format.ts` `curl`); pasted into `cmd.exe`, a URL with `&whoami&` runs a second command                           | Confirmed: single quotes do not protect `&` in `cmd.exe`. Needs the person to paste a copied command into `cmd`                                              | Fixed, plan D (`2026-12-09-proxy-windows-hardening.md`)                                                                                                                  |
| 2   | P2   | Empty WebSocket fragments bypass the 16 MB limit: `_limited_relay` sums payload bytes only, `frame_buf` grows by one entry per fragment; the sum is quadratic  | Confirmed in `hangar_proxy.py` `_limited_relay`                                                                                                              | Fixed, plan A (`2026-12-09-proxy-addon-hardening.md`)                                                                                                                    |
| 3   | P2   | HTTP/2 and 3 request bodies without `Content-Length` are buffered whole for `GET`, `HEAD`, `OPTIONS` (`requestheaders` excludes these methods from streaming)  | Confirmed in code. Streaming every such request changes how all HTTP/2 GETs are captured, so it is a decision, not a one-line fix                            | Fixed, plan A (`2026-12-09-proxy-addon-hardening.md`)                                                                                                                    |
| 4   | P2   | A `proxy.env` call still in `pickPort()` at `deactivate` calls `listen` afterwards and starts the engine again                                                 | Confirmed                                                                                                                                                    | Fixed: an activation generation; such a call fails with `Proxy bay stopped`. `index.test.ts` "does not bind for a proxy.env call still picking its port at deactivate …" |
| 5   | P2   | `listen` in the addon rolls back mode and credentials only when `settle()` returns a failed server; a `TimeoutError` leaves both, and the bay forgets the port | Confirmed in `hangar_proxy.py` `listen`; needs a test against a real mitmdump that does not settle                                                           | Fixed, plan A (`2026-12-09-proxy-addon-hardening.md`)                                                                                                                    |
| 6   | P2   | The protocol bounds only queued writes, not commands already sent and awaiting a reply; the addon turns each stdin line into a coroutine without a bound       | Confirmed in code. Commands come only from the bay (one `listen` per watched session); no realistic path to 1 000 at once                                    | Fixed, plan A (`2026-12-09-proxy-addon-hardening.md`)                                                                                                                    |
| 7   | P2   | On Windows `startShell` read inherited CA variables by their upper-case name only: `ssl_cert_file` was not passed to `proxy.env`, then `withProxy` replaced it | Confirmed                                                                                                                                                    | Fixed: `inheritedCa(env, platform)` reads every spelling on Windows, the last wins (as `withProxy`). `sessions.test.ts` "inheritedCa …"                                  |
| 8   | P2   | Unfinished SSE events keep one array entry per chunk; only payload bytes count against the 1 MB budget (800 000 one-byte chunks: about 4.5 MB heap)            | Confirmed in `store.ts`                                                                                                                                      | Fixed, plan B (`2026-12-13-proxy-store-har.md`)                                                                                                                          |
| 9   | P2   | `flow.error` carries no byte counts and the addon sends no `flow.done` after it, so the session counters miss the bytes of failed transfers                    | Confirmed (`error` in the addon, `flow.error` in `store.ts`). A fix changes the addon and must not count twice for WebSockets, whose `websocket_end` follows | Fixed, plan A (`2026-12-09-proxy-addon-hardening.md`)                                                                                                                    |
| 10  | P2   | HAR exports compressed bodies as sent (gzip bytes as `content.text`); HAR 1.2 expects decoded content                                                          | Confirmed. Bodies are kept as sent by design (ADR 0049); decoding needs a bounded inflate with a fallback for cut bodies                                     | Fixed, plan B (`2026-12-13-proxy-store-har.md`)                                                                                                                          |
| 11  | P2   | A shown detail stays visible and copyable after its refresh fails with `Unknown flow`                                                                          | Confirmed (`Detail.tsx`: `shown` ignored `missing`)                                                                                                          | Fixed: `shown` is empty while `missing`, the detail says "no longer stored". `App.test.tsx` "drops a shown detail once its flow is no longer stored …"                   |
| 12  | P3   | HAR `redirectURL` is always empty, also with a `Location` header                                                                                               | Confirmed                                                                                                                                                    | Fixed: `redirectURL` is the stored `Location` header. `index.test.ts` "exports …"                                                                                        |

Codex found nothing in caller, origin and session isolation of `flow.list`/`flow.get`, in the
required header, query and user-info redaction, in rendering untrusted content (React text only),
in the synchronization of CA renewal with `proxy.env`, in HAR required fields and types, and in
the host and packaging integration.

## Second pass (security, and the fixes above)

| #   | Sev. | Finding                                                                                                                                                                                 | Verdict                                                                                                                                                      | Handling                                                                                                                                                                                                      |
| --- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 13  | P2   | Fix 4 is incomplete: a CA renewal running at `deactivate` restarts the engine afterwards (renewal, cached `proxy.env`, deactivate, then the old process ends)                           | Confirmed: the generation check guards only new binds. Coordinating deactivate with renewal and cached rebinds touches several paths                         | Fixed, plan C (`2026-12-13-proxy-lifecycle.md`)                                                                                                                                                               |
| 14  | P2   | Inherited CA files and `upstreamCaFile` were copied whole: a file holding a certificate and its private key put the key into the session bundle or `upstream.pem` (default modes, 0644) | Confirmed in `ca.ts` `bundle` and `upstream`                                                                                                                 | Fixed: only `CERTIFICATE` blocks are copied, so bundles and `upstream.pem` hold no key and their default modes are fine. `ca.test.ts` "copies only certificates … never a private key"                        |
| 15  | P2   | On Windows `mkdir(mode)` and `chmod` set no DACL: a data folder whose ACL lets other users read keeps the CA key readable for them                                                      | Confirmed as a limit of Node on Windows; the effective DACL of a real installation was not checked (`UNBEKANNT`). Agents of the same user can read it anyway | Fixed, plan D (`2026-12-09-proxy-windows-hardening.md`)                                                                                                                                                       |
| 16  | P2   | URLs in headers that are not secret by name (`Location`, `Referer`) are not redacted: `?token=…` and user info stay in events, store, detail, curl and HAR (now also `redirectURL`)     | Confirmed (`redact_headers` matches names only). Fix 12 copies an already exported header value; it adds no new exposure                                     | Fixed, plan A (`2026-12-09-proxy-addon-hardening.md`)                                                                                                                                                         |
| 17  | P2   | `flow.error` passes mitmproxy's message unredacted; a parser error quotes the broken header line (`Invalid header line: b'Set-Cookie session=…'`)                                       | Confirmed in `hangar_proxy.py` `error`                                                                                                                       | Fixed, plan A (`2026-12-09-proxy-addon-hardening.md`)                                                                                                                                                         |
| 18  | P3   | Proxy credentials are compared with `==`                                                                                                                                                | Confirmed; no practical timing attack shown (loopback, random 128-bit password)                                                                              | Fixed: `hmac.compare_digest` on bytes. No red test possible (same behaviour); `engine.integration.test.ts` with a real mitmdump (407 without, with a wrong and with another listener's password; 200 with it) |

On the fixes: 4 handles the `pickPort()` case (finding 13 for the rest), 7 matches the spelling
rule of `withProxy`, 11 adds no race, 12 is correct but carries finding 16. Nothing found in
upstream verification (`ssl_verify_upstream_trusted_ca`, never `ssl_insecure`), the macOS
distrust filter, pass-through escaping, anchoring and host/port checks (IPv6 included),
`tls.failed`, password leaks (logs, events, UI, HAR, `HANGAR_DEBUG`, process arguments) and
listener addresses (only `127.0.0.1`).

No third pass: fixes 14 and 18 are covered by their tests and the integration test with a real
mitmdump.

## Proposed plans for the open findings

Taken over as roadmap step 8 "Hardening" (decided 2026-12-07), order A, D, B, C. All four
plans are done (2026-12-13; every finding of the tables above is fixed). Follow-ups from
their own reviews (A2, A3, HAR `charset`) are listed under step 8 in `docs/roadmap.md`.

- **A – addon hardening** (findings 2, 3, 5, 6, 9, 16, 17): count fragments as well as bytes and
  keep the sum incrementally; decide whether HTTP/2 and 3 requests without a length are streamed
  whatever the method; roll back a listener on any failed `settle()`; bound replies awaited and
  commands read; send the byte counts once with the end of a failed flow; redact URLs inside
  `Location`, `Referer` and similar headers; replace raw protocol text in errors with a
  category. Each with an integration test against a real mitmdump 12.3.1.
- **B – store and HAR** (findings 8, 10): merge small pending SSE chunks or count their
  overhead; decode `gzip`, `deflate` and `br` bodies for the HAR with a size bound, keep cut or
  undecodable bodies as sent and say so in the entry.
- **C – lifecycle** (finding 13): `deactivate` waits for a renewal and cached rebinds, and none of
  them starts the engine of a deactivated bay.
- **D – Windows** (findings 1, 15): "Copy as curl" for the shell of the platform (or named as a
  POSIX command); a restrictive DACL on the CA folder before mitmdump writes its key.

## Checks of step 6 that were manual (PR #68), as far as automatable

- **HAR**: two exports from E2E runs on macOS, written out by a temporary, not committed change
  to the specs: one from `proxy-ca.spec.ts` with a real mitmdump 12.3.1 (a `curl` with an
  `Authorization` header), one from `proxy-ui.spec.ts` with the fake engine (10 entries: JSON,
  SSE, WebSocket text and binary, binary request and response bodies, a failed request, a
  failed TLS `CONNECT`, an IPv6 tunnel). `har-validator` 5.1.5 (HAR 1.2 JSON schema, installed
  outside the repository): both valid. Own checks: ISO 8601 times, `time` equals the sum of the
  timings, URLs parse (IPv6 in brackets), `content.size` equals the decoded length, base64 is
  canonical, `bodySize` integers, WebSocket messages typed. Only `httpVersion` is empty
  (allowed by the schema; not stored). The real export keeps `Authorization` redacted. No HAR
  left the machine. Importing it into Chrome DevTools (Network, Import HAR) needs the
  DevTools UI and stays manual.
- **Accessibility**: axe-core light and dark, 0 violations, on every proxy view: engine stopped,
  install hint (mitmdump missing), main view, every detail tab of a JSON, a WebSocket, a binary,
  a failed, a failed-TLS and a tunnel row (the SSE row's tabs were not scanned), paused, export and renewal dialogs, named
  session, pass-through action and list (the existing specs plus a temporary, not committed
  scan). In code: the engine line and the detail's copy confirmation are `role="status"`;
  dialogs are modal `<dialog>` labelled by their title; tabs follow WAI-ARIA; buttons have
  names. Seen for a screen reader pass: the selected row is marked only with `aria-selected`
  on a `<tr>` of a plain table, which screen readers may not announce, and a failed export or
  renewal gives no message. A real VoiceOver pass stays manual.
- **Windows and Linux**: CI run 47532830508 (main, 75b3aa6). E2E runs on macOS only
  (`.github/workflows/ci.yml`), so none of `proxy.spec.ts`, `proxy-ui.spec.ts`,
  `proxy-ca.spec.ts` runs on `windows-latest` or `ubuntu-latest`. Both run the proxy bay's
  unit tests and `engine.integration.test.ts` (9 tests, real mitmdump 12.3.1) and
  `scripts/check-proxy-addon.mjs` on the packaged app. Skipped there: `ca.test.ts` 3 on Windows
  (file modes, two macOS trust tests), 2 on Linux (macOS); `check-proxy-addon.test.ts` 4 on
  Windows.
