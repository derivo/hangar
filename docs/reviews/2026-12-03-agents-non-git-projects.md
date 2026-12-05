# Review: projects without Git (2026-12-03)

Reviewer: Codex (`codex exec -s read-only`), on the staged diff against `origin/main` of
`feat/agents-non-git-projects`. Scope: `bays/agents/src/main/{git,sessions,types,messages}.ts`,
`bays/agents/src/ui/ProjectPane.tsx`, `bays/agents/src/ui/messages.ts`, their tests, `e2e/m3-agents.spec.ts`,
`e2e/server.spec.ts`, `e2e/i18n.spec.ts`, ADR 0051 and the docs. Focus: remaining git calls for
`git: false` projects (restore, worktree sessions, handovers, `share.ts`, `agent-config.ts`,
`deleteBranch`, `projectDetails`, `closeSession`), unchanged behavior for repositories, path
resolution, the server's `checkedFolder`, UI and docs. Every finding was checked against the code.

| #   | Sev. | Finding                                                                                                                                                           | Verdict                                                                            | Change                                                                                                                                                                                                                                                    |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | P2   | `repoRoot` turned every git error into "no repository": a repository git refuses (dubious ownership) was stored as a plain sub folder with `git: false`, for good | Confirmed. git's stderr is localized, so the cases cannot be told apart by message | `repoRoot` returns `undefined` only if no folder from `path` up to the root contains `.git`; otherwise git's error is thrown and nothing is added. Test "passes on a git error inside a repository …" (`.git` with a broken `gitdir`), red before the fix |
| 2   | P3   | The project overview explained "no Git" only next to the sessions table, so not right after adding the folder or after the last session closed                    | Confirmed                                                                          | The hint is shown above the sessions, with or without sessions. Test "explains a folder without Git also before its first session", red before the fix                                                                                                    |
| 3   | P3   | `docs/STATUS.md` points to this review file, which did not exist yet                                                                                              | Confirmed as order of work: the file is written after the review                   | This file                                                                                                                                                                                                                                                 |

No further findings for restore, `share.ts`, `agent-config.ts`, `closeSession` and `checkedFolder`.
Codex ran typecheck, Prettier and two runtime probes of its own (exit 0); the unit and E2E
suites did not run in its read-only sandbox and were run outside it.
