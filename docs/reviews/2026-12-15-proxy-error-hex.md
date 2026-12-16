# Review: proxy error text without byte dumps (2026-12-15)

Reviewer: Codex (`codex exec -s read-only`), one round on the uncommitted diff of
branch `fix/proxy-error-hex` against `main` (a0b4ded).

## Context

Finding A3 of the proxy addon review (`docs/reviews/2026-12-09-proxy-addon-hardening.md`):
`tls.failed` (`data.conn.error`) and the `tunnel` row (`flow.error.msg`) forwarded
mitmproxy's raw error text. For a broken ClientHello mitmproxy 12.3.1 writes
`Cannot parse ClientHello: <hex of the received buffer>`
(`mitmproxy/proxy/layers/tls.py:574`), so bytes the client sent reached the detail
view, agents through `flow.get` and the HAR export (`store.ts` keeps `error`,
`har.ts` exports it).

Decision (Dennis): keep the readable cause, drop the byte dumps, cap the length. The
"Pass through this host" button uses the flow's URL, not the error text
(`bays/proxy/src/ui/Detail.tsx`), so it is unaffected.

## Change

- `bays/proxy/src/addon/hangar_proxy.py`: `readable()` replaces hex runs of 16 or
  more characters and bytes literals (`b'…'`, `b"…"`) with `…` and cuts the text to
  200 characters; `None` stays `None`. Both `tls_failed_client` and `tcp_end` /
  `tcp_error` use it, so no raw bytes leave the mitmdump process.
- Red, then green: test "never forwards the bytes of a broken ClientHello in
  tls.failed (A3)" in `engine.integration.test.ts` (real mitmdump 12.3.1). Before the fix the
  event carried `Cannot parse ClientHello: 160301…` with the client's bytes as hex
  (396 characters); after it, `Cannot parse ClientHello: …`.

## Findings

| #   | Sev. | Finding                                                                                | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --- | ---- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | P2   | The new test covers `tls.failed` only; the `tunnel` path calls `readable()` separately | Confirmed as a test gap, not a bug. In mitmproxy 12.3.1 a TCP flow gets an error only when its server connection fails (`proxy/layers/tcp.py:84`, `str(err)` of the connect error, no client bytes), and with the default `connection_strategy` `eager` a failed CONNECT is answered 502 before any tunnel row exists. No real mitmdump run produces a hex-bearing tunnel error, so the path stays covered by code reading only |

Codex found no regex fault: hex runs and simple bytes literals match, no source of
catastrophic backtracking, `None` handled, the cap applies after the replacement.

## Not checked

- The QUIC layer also quotes bytes as hex (`proxy/layers/quic/_stream_layers.py`);
  the proxy bay listens in `regular` mode only, so it does not reach these events.
- `pnpm test:e2e`: no visible UI behavior changed.
