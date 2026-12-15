# bays/proxy – Proxy (`dev.hangar.proxy`)

Purpose: runs mitmproxy (`mitmdump`) as a local intercepting proxy for watched
agent sessions and shows their traffic per project and session (ADR 0049,
steps in `docs/roadmap.md`, "Proxy bay"). Steps 1–8 done (ADR 0049 accepted
2026-12-06; step 8, hardening with plans A addon, D Windows, B store and HAR and C
lifecycle, done 2026-12-13; follow-ups A2 and HAR `charset` open, A3 done, see the roadmap): the engine (step 2), watched sessions through it (step 3), the flow
store with `flow.list` and `flow.get` for agents (step 4), the flow view (step 5),
HAR export, pass-through and CA renewal (step 6); final review in step 7
(`docs/reviews/2026-12-06-proxy-final-review.md`).

## Layout

- `manifest.json` – id, `proxy.env`, `proxy.status`, `flow.list`, `flow.get`,
  `uses` `dev.hangar.agents/session.info` and `project.list`, settings
  `maxFlows`, `maxMegabytes`, `rules`, `mitmdumpPath`, `upstreamCaFile`.
- `src/main/index.ts` – `proxy.env` (ports per session, origin keys, 60 s
  before a freed port is used again), `proxy.status`, unbinding on
  `onAgentSessionEnded`, `flow.list`/`flow.get`, the UI channels. A `proxy.env` call
  that picks its port after `deactivate` fails with `Proxy bay stopped` instead of
  starting the engine again. `deactivate` stops the engine only after a running CA
  renewal, the last settings restart and cached rebinds; none of them starts the engine
  once `deactivate` began (a cached rebind fails with `Proxy bay stopped`).
- `src/main/store.ts` – `FlowStore`: ring buffer by count and bytes, flows by
  id, bodies, stream chunks and messages up to 1 MB per direction and 10 000
  messages per flow (SSE split into events unless compressed; every 64 chunks of an
  unfinished event are merged into one string), classes by
  `rules` (first match), counters per session key, pause rows, new and changed
  flows to the UI every 250 ms. Open flows that are evicted stay as small
  orphans (at most 10 000) so their end still counts bytes and errors.
- `src/main/har.ts` – HAR 1.2 of stored flows: headers and URL as stored (redacted),
  bodies as kept (text, else base64), SSE events as the response text, WebSocket messages
  as Chrome's `_webSocketMessages`, Hangar's own fields under `_hangar`; `log.comment`
  carries the bodies warning; `redirectURL` is the `Location` header. Not stored, so not
  exported: `httpVersion` (empty) and timings other than `wait`. A binary request body is
  base64 in `postData.text` with `comment: 'base64'` (HAR 1.2 has no encoding field
  there). `gzip`, `deflate` and `br` response bodies are decoded (`compression` = bytes
  saved), at most 64 MB decoded per export; a cut, broken, too big or otherwise encoded
  body stays as sent with `content.comment` `Not decoded (<encoding>)[: cut|broken|too big]`.
  Not done: transcoding a non-UTF-8 `charset` (UTF-16 bytes that are valid UTF-8 pass as
  text); request bodies stay as sent.
- `src/main/sessions.ts` – project, name, color, status, agent and
  `watchActive` per session key from `session.info`, at most every 5 s; an
  ended session keeps its last values.
- `src/addon/hangar_proxy.py` – the mitmdump addon; `pnpm build` copies it to
  `dist/addon/`. `pnpm lint` compiles it (`scripts/check-python.mjs`).
- `src/main/engine.ts` – finds and starts `mitmdump`, version check, restart
  with backoff 1 s, 5 s, 30 s and the same listeners, stop. Interface `Engine`;
  tests use a fake process (`engine.test.ts`) or a real mitmdump
  (`engine.integration.test.ts`).
- `src/main/protocol.ts` – JSON lines to and from the addon, request ids, 5 s
  per command, at most 1 000 commands awaiting a reply, queue up to 8 MB, counted warnings.
- `src/main/ca.ts` – CA folder (0700, key files 0600; on Windows the whole DACL of the folder
  and its files replaced by one for the user's SID alone, `icacls /restore` from System32), `upstream.pem` (system
  roots plus `upstreamCaFile`; from that file and inherited ones only `CERTIFICATE` blocks,
  never a key; macOS roots: `cert.pem`, keychain and Node's
  bundled roots, each once, minus roots the keychain denies), session bundles
  `bundles/<generation>/<session>-<hash>.pem`, the CA alone next to them
  (`caOnly()`, for `curl.exe`), `renew()`.
- `src/ui/` – the flow view (step 5): `App.tsx` (header with engine and pause,
  sessions by project, filters, virtual table), `Detail.tsx` (tabs), `format.ts`
  (sizes, times, redaction marks, JSON, curl: for `cmd.exe` on Windows, else POSIX), `api.ts` (channels), `messages.ts`,
  `Dialog.tsx` (modal dialog of the export and the renewal).

## Functions

| Function       | Who            | Effect                                                                                                                                                               |
| -------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `proxy.env`    | agent bay only | `{ sessionId, inherited }` → `{ env, bundle, caFile, gitConfig? }`: binds the session's port, answers after the bind (ADR 0049, step 3)                              |
| `proxy.status` | bays only      | `{ engine: 'running' \| 'missing' \| 'failed', version?, reason? }`: `running` also before the first start when `mitmdump` is found; `restarting` counts as `failed` |
| `flow.list`    | own session    | `{ since?, classes?, text?, limit? }` → `{ flows, more }`, newest first (sensitive; `docs/mcp.md`)                                                                   |
| `flow.get`     | own session    | `{ id }` → the flow with headers, bodies, messages, `truncated` (sensitive; `docs/mcp.md`)                                                                           |

`proxy.env` accepts only the caller `{ kind: 'bay', bayId: 'dev.hangar.agents' }`
or `{ kind: 'local-server', bayId: 'dev.hangar.agents' }` without a session; the
origin (`dev.hangar.agents` or `local-server:dev.hangar.agents`) and the session
id form the key, so the same id from another origin gets its own port. Repeated
calls keep port and password (also after a shell restart); the bundle is built
again from `inherited` and gets a new path only when its content changes.
`env`: `HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` (`http://hangar:<password>@127.0.0.1:<port>`)
and `NO_PROXY=localhost,127.0.0.1,::1` in upper and lower case, the CA variables
(`CERT_VARS` in `ca.ts`) pointing to the bundle and `GIT_HTTP_PROXY_AUTHMETHOD=basic`.
On Windows `gitConfig` is `[['http.sslBackend', 'openssl']]`. A failed bind is not
cached; the next shell start tries again. A cached port is bound again at every
call (a no-op for a bound port), so a shell never starts for a listener the engine
lost; an end waits for such a bind before it unbinds. A
port bound, binding or unbinding is never handed out twice; the 60 s before reuse
count from the end of the unbind.

`flow.list` and `flow.get` accept only `{ kind: 'session', bayId: 'dev.hangar.agents' }`
and `{ kind: 'local-server', bayId: 'dev.hangar.agents', sessionId }`; the key is
`<origin>/<session id>` as for `proxy.env` (the port's key, set when it is bound and
dropped when it is unbound). Another session's flow is `Unknown flow`, anything else
`No session`. Both are `sensitive`, so "For this session" releases one session only.

## UI channels

`status` (engine, event `status`), `state` (engine, `paused`, `settingErrors`,
`missing` (why `mitmdump` is not found, else `null`), `maxFlows`, projects in the order of `project.list` with their sessions and counters; asks
`session.info` at most every 5 s per session), `flows({ project?, session?,
classes?, text?, errorsOnly?, before?, limit })` (newest first, `session` is the
key, `before` a time in ms, pause rows included), `flow.get(id)`, `clear({
project?, session? })`, `pause(boolean)`, `export({ ids? })` (HAR 1.2 of these
flows, else of all stored ones; the UI saves it as a download, Electron asks where),
`passThrough({ host, port, remove? })` (adds or removes `host:port`, lower case, in
`state.passThrough`), `renewCa()`. Events `flow` (new and changed rows, batched every
250 ms) and `state`. `state` sessions carry `staleCa`: the running shell got its
bundle before the last renewal ("restart to trust the new CA").

## Addon protocol

Commands (stdin, `{ id, op, … }`): `listen { port, password }`,
`unlisten { port }`, `capture { on }`, `ignore { hosts }` (regular expressions
of `host:port`). Each gets `{ type: 'reply', id, ok, error? }`; `listen`
answers after the listener is bound or failed.

Events (stdout): `hello { version }` at start, `flow.request`, `flow.response`
(headers redacted, body base64 up to 1 MB or `null` when streamed),
`stream.chunk`, `flow.done { bytesUp, bytesDown, closeCode? }` (once per flow, also after
`flow.error`, except for a WebSocket, which ends with `websocket_end`), `flow.error` (a
category, never mitmproxy's text: it may quote a header line), `ws.message`,
`ws.tooLarge` (`buffered`: payload bytes plus 256 per fragment), `tunnel` (pass-through hosts, bytes only),
`tls.failed` (mitmproxy's text without byte dumps, at most 200 characters), `dropped { count }`, `warning`. Types: `src/main/protocol.ts`.

## Pitfalls

- UI: flows are untrusted. Render URLs, headers, bodies and messages as React text
  only, never as HTML. Redacted values are the addon's mask `•••• (N chars)`;
  `splitRedacted()` marks them.
- UI: the table is virtual with a fixed row height (`ROW` in `App.tsx`, 28 px in
  `styles.css`): change both together. Selecting a row changes only attributes, so
  focus stays on its button; only one row button is in the Tab order.
- UI: the E2E test (`e2e/proxy-ui.spec.ts`) runs a fake `mitmdump`
  (`e2e/fixtures/fake-mitmdump.mjs`) through the setting `mitmdumpPath`; the test's
  lines become addon events.

- Pass-through: the list lives in `<dataDir>/pass-through.json`, not in the app's
  settings (a bay cannot write its settings). Each entry becomes `^<escaped host:port>$`
  for `ignore_hosts` (`ignorePattern()`: every character but word characters and `:`
  escaped); mitmproxy matches with `re.search` and `IGNORECASE` against the server
  address, Host header and SNI, each with the port, for new connections only. Host and
  port come from traffic: only `[\w.:[\]-]` and ports 1–65535 are accepted.
- CA renewal (`renewCa`, ADR 0049 order): `proxy.env` waits while it runs, `ca.renew()`
  removes the CA and starts the next generation, a started engine restarts with its
  listeners (mitmdump writes the new CA, 0600 by its own umask, folder 0700), then
  answers resume. An answer that was being built when the renewal began is built
  again; a call whose session ended while it waited fails with `Session ended` instead
  of binding a port nobody unbinds. `ignore` and `capture` sent during an engine start
  wait for it, so the running mitmdump gets the current value. Port and password stay; bundles of the old generation stay unchanged and are
  not removed yet.
- Settings are single-line text fields: rules are separated by `;` (or line
  breaks). An invalid rule is skipped and named in `state.settingErrors`; the
  valid ones stay active. Empty, or without a single valid rule, the default
  rules apply. An invalid limit falls back to 5000 flows or 200 MB and is named
  the same way. Rules classify flows that start after the change.
- Pause sets the store paused before `capture false` reaches the addon, so
  nothing is stored even while the command travels. A flow open at the pause
  that ends during it stays `open` (its end was not recorded).
- Counters count what arrived; eviction keeps them, `clear` resets them.
- mitmproxy `>=12.3,<13` only: the WebSocket limit wraps the private
  `WebsocketLayer.relay_messages`. Another version fails with the reason.
- After the 1009 close frame the addon keeps reading each side and closes its
  TCP connection only after that side's close answer or end, at the latest after
  `WS_CLOSE_WAIT` (2 s). The client goes last: closing it ends the whole
  connection in mitmproxy, server included. Closing at once while the peer still sends makes the
  kernel reset the connection, and Node then destroys the socket on the write
  error before it reads the close frame. Closing from the client's own reading
  task also hits a cancel race in mitmproxy 12.3.1 (`handle_connection` gets the
  `CancelledError` while awaiting `server_event`, outside its `try`) that never
  closes the client socket.
- `mitmdump` starts with `server=false`: an empty `mode` is refused, and the
  default `regular` would bind port 8080. The first `listen` turns the server on.
- mitmdump's Python cannot read inside `app.asar`, and `asarUnpack` does not
  reach files mapped in from `bays/`: `installAddon()` copies the addon into
  the data folder (`addon/hangar_proxy.py`) at activation.
- stdout carries only the addon's JSON lines: the addon points mitmproxy's
  log and dumper to stderr and writes through a bounded queue, so a slow bay
  never blocks the proxy (extra lines are dropped and counted).
- Redaction: `redact_url` handles absolute and relative URLs (query and fragment
  parameters, user info, also after `\\` or without slashes; tabs and line breaks dropped
  as browsers do); it also runs on `Location`, `Content-Location` and `Referer`.
- `tls.failed` and `tunnel` errors are mitmproxy's text through `readable()`: hex runs of
  16 or more characters and bytes literals become `…` (a broken ClientHello is quoted as
  hex of the client's bytes), cut to 200 characters (A3, review 2026-12-15). The text
  stays readable; "Pass through this host" uses the flow's URL, not the text.
- Open: a failed flow counts 0 bytes for a buffered body cut off midway (mitmproxy keeps
  it in the layer, not on the flow). Review 2026-12-09.
- The addon runs at most 1 000 commands at once (`MAX_COMMANDS`; more get an error reply);
  a `listen` that fails, also by not settling within 4 s, drops its mode and credentials.
  `HANGAR_PROXY_SETTLE_S` and `HANGAR_PROXY_MAX_COMMANDS` exist for the integration test only.
- HTTP/2 and 3 requests without `Content-Length` are streamed whatever the method;
  mitmproxy streams only when the body is still open, so a GET without one is unchanged.
- When stdin ends (the bay is gone) the addon shuts mitmdump down.
- `unlisten` closes open connections of that listener through
  `proxyserver.connections`; removing the mode alone keeps them.
- Proxy credentials are checked per listener by the addon (plain HTTP per
  request, HTTPS at CONNECT), not by mitmproxy's `proxyauth`.
- macOS: Node's bundled roots ignore the keychain, so `distrustedRoots()` reads
  the user and admin trust settings (`security trust-settings-export`, parsed as
  a plist) and `systemRoots()` drops denied roots by SHA-1. As in trustd: admin
  settings of a certificate overrule its user settings; `DisableUserTrustSettings`
  in `/Library/Preferences/com.apple.security.plist` turns the user domain off;
  entries are converted as `copyTrustSettings` does (an unknown DER policy OID
  drops all settings of the certificate in that domain, an unresolved string OID
  means no policy, options are not copied, an entry with none of policy,
  application, host, allowed error, result and key usage is dropped); the first entry that applies to a TLS server check decides,
  `Unspecified` included (no application or host, key usage absent, any or the
  usage of the role, policy absent, unresolved or SSL, name absent or exactly
  `sslServer`). A self-signed root is checked as chain signer (SignCert, 8) and
  as leaf (0) and dropped if either is denied.
  Unreadable settings warn once and filter nothing.
- The engine starts with the first `listen`, not with Hangar, so the CA
  exists only after the first bind: `proxy.env` binds first, then builds the
  bundle.
- With a local server the bay runs there (`IN_SERVER`), like the agent bay.
- Windows, "Copy as curl": each argument is quoted for the C runtime and then every
  character but a safe set is escaped with `^` (quotes too), so `cmd.exe` sees no quoted part;
  `%` gets a `^` after it. A body with a line break is left out. Not safe for PowerShell
  (the label says cmd.exe). Limits: a variable whose name starts with `^` defeats the `%`
  escape, and with delayed expansion on (`cmd /v:on`) `!NAME!` is expanded (no second
  command, but a changed argument). Tested for real in Windows CI (`format.test.ts`).
- Windows: `curl.exe` (schannel) ignores the CA variables; only
  `curl.exe --cacert <ca-only file> --ssl-no-revoke …` works (ADR 0049, step 3).
- Codex hands MCP servers it starts only the variables in their `env_vars`, so
  those connect directly unless `env_vars` names `HTTPS_PROXY`, `https_proxy`,
  `HTTP_PROXY`, `http_proxy`, `NODE_EXTRA_CA_CERTS` and `SSL_CERT_FILE`.
