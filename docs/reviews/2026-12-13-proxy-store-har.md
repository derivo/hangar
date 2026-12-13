# Review: proxy bay, step 8 plan B – store and HAR (2026-12-13)

Reviewer: Codex (`codex exec -s read-only`, codex-cli 0.175.0) on the diff of
`fix/proxy-store-har` (commit e4f2681) against `origin/main` 9540dea. Scope: findings 8 and 10
of `docs/reviews/2026-12-06-proxy-final-review.md` – merged pending SSE chunks
(`bays/proxy/src/main/store.ts` `events`) and decoded response bodies in the HAR export
(`bays/proxy/src/main/har.ts` `decode`), with their tests. Codex ran read-only probes and 100
differential SSE runs against `origin/main` (no regression); its Vitest run started 0 tests
(`EPERM` in the sandbox), so the suite was run outside it.

Every finding was checked against the code. Fixes are test-first (tests named "Codex review
2026-12-13" in `har.test.ts` that failed before the fix).

| #   | Sev. | Finding                                                                                                                                  | Verdict                                                                                                | Handling                                                                                                        |
| --- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| 1   | P2   | Only successful decodes reduce the export's budget; every too big body inflates the whole rest again before it fails                     | Confirmed: `maxOutputLength` fails only after inflating up to the rest                                 | Fixed: a too big body uses up the rest, later bodies stay as sent ("a body over the limit uses the rest of it") |
| 2   | P2   | Decoded text ignores the `charset` of `Content-Type`; HAR 1.2 asks for text transcoded to UTF-8 (UTF-16 bytes that are valid UTF-8 pass) | Confirmed, but not part of finding 10: uncompressed bodies were exported the same way before this step | Not fixed here; noted in `bays/proxy/CLAUDE.md`                                                                 |
| 3   | P3   | The decoder lookup accepts inherited properties: `Content-Encoding: constructor` returns the bytes with `compression: 0` and no comment  | Confirmed                                                                                              | Fixed: own keys only (`Object.hasOwn`), test row "inherited"                                                    |

Not covered by this step: a broken body that inflates a lot before its error (for example a
corrupted gzip trailer) does not reduce the budget, each such body stays bounded by the rest;
request bodies (`postData`) are still exported as sent.

No second pass: no secret, key or command path changed.
