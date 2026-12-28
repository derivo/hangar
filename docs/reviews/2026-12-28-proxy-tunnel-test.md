# Review: test for the tunnel error text (2026-12-28)

Scope: `bays/proxy/src/main/engine.integration.test.ts`, new test "never forwards byte
dumps or long text in the error of a tunnel row (A3)". Test-only change.

Reviewer: Codex (`codex exec -s read-only`), one round on the uncommitted diff against
`main` (d01e3d5).

## Gap

`readable()` (`bays/proxy/src/addon/hangar_proxy.py:56`) is applied on two paths:
`tls_failed_client` (`:552`) and `tcp_end` / `tcp_error`, the `tunnel` row (`:535`). Only
`tls.failed` had a test ("never forwards the bytes of a broken ClientHello in tls.failed
(A3)"); the 2026-12-15 review (`docs/reviews/2026-12-15-proxy-error-hex.md`, finding 1)
left the `tunnel` path covered by code reading only.

## How the test reaches the branch

In mitmproxy 12.3.1 a TCP flow gets an error only when the TCPLayer itself fails to open
the server connection (`proxy/layers/tcp.py:80-85`, `str(err)` of the connect error). With
the default `connection_strategy` `eager`, the HTTP layer opens it on CONNECT and answers
502 when that fails (`proxy/layers/http/__init__.py:786-797`), so no tunnel row with an
error exists in the bay's own configuration. The test therefore starts a second engine
with `--set connection_strategy=lazy`, makes `127.0.0.1:<closed port>` a pass-through host
and opens a CONNECT to it: mitmproxy answers 200, the TCPLayer's connect is refused and
`tcp_error` fires.

The real connect error (`[Errno 61] Connect call failed ('127.0.0.1', …)` on macOS) quotes
no bytes. A test addon loaded before ours (`-s` before the engine's own `-s`) appends a hex
run, a bytes literal and 300 characters of text to `flow.error.msg` in `tcp_error`. The
test asserts the row's error is exactly 200 characters, ends with `…`, has `… …` where the
dumps were, no hex run of 16 or more, no `b'` and the hex nowhere in the events.

`engineWith` takes optional extra mitmdump arguments for this.

## Not weakened

- With `readable()` removed from the `tunnel` path (temporary edit, not committed) the
  test fails: `expected '[Errno 61] Connect call failed (\'127…' to have a length of 200 but got 413`. So the row came from mitmproxy's own `tcp_error`.
- Five runs of the whole file after the change: 19 passed each time.

## Codex findings

| #   | Sev. | Finding                                                                                                                     | Verdict                                                                                                                                                 |
| --- | ---- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | P2   | `docs/STATUS.md` points to this review file, which did not exist yet                                                        | Confirmed; this file is it                                                                                                                              |
| 2   | P2   | The proxy port and the "closed" port come from two `freePort()` calls in a row and may be the same, the OS reusing the port | Confirmed as possible. The closed port is now picked after the proxy listens, so the OS cannot hand out the proxy's port; five runs green after the fix |

Codex confirmed that the test drives the real `tcp_error` path, that it would fail
without `readable()`, and that the addon order and the Python and regex escaping are
right. It did not run the test.

## Not checked

- Windows connect-refused timing locally (about 2 s for a refused loopback connect); the
  wait allows 10 s. CI on Windows is the proof.
