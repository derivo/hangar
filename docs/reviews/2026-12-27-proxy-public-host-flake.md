# Review: proxy public-host test flake (2026-12-27)

Scope: `bays/proxy/src/main/engine.integration.test.ts`, test "reaches a public
HTTPS host with the system roots". Test-only change.

Reviewer: Codex (`codex exec -s read-only`).

## Failure

macOS, run 51043486105, attempt 1 (`d0f46a4`, 2026-12-22): example.com answered
the runner with Cloudflare's 403 "Attention Required" page; the test expected 200. Passed on the rerun.

## Purpose and decision

The test proves that mitmproxy verifies a real public certificate chain against
the bundle the bay builds (`ssl_verify_upstream_trusted_ca`: system roots plus
inherited extra certificates plus the upstream CA setting, ADR 0049 "Trust").
A local HTTPS server signed by a test CA cannot prove that: it would pass with
the test CA alone, without any system root in the bundle. So the public host
stays.

The status of example.com is not what the test is about. It now accepts any
status, as long as the addon reported a `flow.response` for the flow with the
status the client saw and no `flow.error`. The addon sends `flow.response` only
from mitmproxy's `response` hook, that is for an answer from upstream
(`hangar_proxy.py:408`); a failed upstream connection, an unverifiable chain
included, goes to the `error` hook and `flow.error` (`hangar_proxy.py:419`), and
the client gets mitmproxy's own 502.

## Not weakened

- Real roots: the test passes (`vitest run engine.integration.test.ts`, 18
  passed).
- Bundle without system roots (`new Ca(dataDir, () => '')`, temporary, not
  committed): the test fails, `expected undefined to match object { status: 502 }`:
  mitmproxy's 502, no `flow.response`. The old test failed there too.
- Still needs the internet; no network fails it, as before.

## Codex findings

None. Codex checked the addon's `response`/`error` hooks, the wait for the
event and the types. It did not run the test against mitmproxy itself; the
check above did.

## Gates

- `pnpm lint`, `pnpm typecheck`: exit 0.
- `pnpm test`: exit 0, 118 files, 1881 passed, 4 skipped (third run; the first
  two failed one test each under a local load average of about 50:
  `apps/server/src/connections.test.ts` "pairs with a server set up over ssh …",
  20 s timeout, the known load limit in `docs/STATUS.md`, and
  `scripts/check-proxy-addon.test.ts` "waits for the rest of a hello split across
  chunks", 1 s check timeout; both pass alone, neither touches this change).
