# Review: agent bay status after an answer (2026-12-15)

Reviewer: Codex (`codex exec -s read-only`, codex-cli 0.175.0) on the uncommitted diff of
`fix/agents-status-after-answer` against `origin/main` 1669af1. Scope: `PostToolUse`,
`PostToolUseFailure` and `Interrupt` hooks with `--from waiting` (`agent-config.ts`), the
optional `from` of `session.setStatus` (`functions.ts`, `sessions.ts`), the CLI option
`--from` (`packages/cli/src/cli.ts`), tests and ADR 0053. Codex ran no tests.

Every finding was checked against the code.

| #   | Sev. | Finding                                                                                       | Verdict                                                                                                                                                         | Handling |
| --- | ---- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 1   | P2   | `packages/cli/src/hangar.test.ts:15` still expects the usage line without `[--from <status>]` | Rejected: the test uses `toContain` with the prefix up to `[--hook]`, which the new line still contains; `vitest run packages/cli/src/hangar.test.ts`: 4 passed | None     |

Codex confirmed without a finding: the `from` guard in `setStatus`, `async: true` only on the two
tool hooks and its rewrite when Hangar's hooks are replaced. The known limit (a subagent's tool
ending while a prompt is still open sets `working` too early) is named in ADR 0053.

No second pass: no secret, key, auth or migration changed.
