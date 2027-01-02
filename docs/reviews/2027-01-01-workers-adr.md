# Review: ADR 0047 workers, decisions of 2027-01-01 (2027-01-01)

Scope: `docs/adr/0047-workspace-workers.md` (status to accepted, decisions of
the person of 2027-01-01, state of the code, new plan), `docs/roadmap.md`
section "Workers on virtual machines". Documentation-only change, no code.

Reviewer: Codex (`codex exec -s read-only`, codex-cli 0.180.0), design review
of the revised ADR against the code on `main` (dbd4ab8).

## Checked against the code before the review

Each contradiction between the ADR of 2026-11-16 and the code was confirmed
at the named lines and is recorded in the ADR section "State of the code":
holder without session (`packages/relay/src/client.ts:694-714,755-761`,
`bays/board/src/main/index.ts:61`), claim rejects only `done`
(`bays/board/src/main/board.ts:103-107`), remote holders never freed
(`index.ts:90-91`), exact `uses` (`packages/sdk/src/manifest.ts:101-110`,
`packages/host/src/bay-runtime.ts:208-215`), remote bay id with name slug
(`client.ts:90-97,622-650`), trust at join deferred
(`docs/adr/0046-workspace-inbox-and-activity-log.md:117-119`), fixed worktree
branch without fetch (`bays/agents/src/main/sessions.ts:405`,
`bays/agents/src/main/git.ts:51-59`), last output line only
(`bays/agents/src/main/job-process.ts:23-31`), immediate SIGKILL
(`job-process.ts:60-75`), `server.env` rewritten with `PATH` only
(`packages/bridge/src/setup.ts:247-253`), whole `process.env` in sessions
(`sessions.ts:805-818`), `origin` only for remote callers (`board.ts:9-14,38,40`,
`index.ts:64-68`), `task.claim`/`task.list` outside the inbox
(`packages/bus/src/bus.ts:336-350`).

## Codex findings

1. **High – the rule for results (`task.finish`) is open.** Valid; an allow
   rule does not pass an inbox function (`bus.ts:337-339`). Resolved by the
   person (2027-01-01): exception to ADR 0046 for `task.finish` only, which
   runs without the inbox and only with the caller's current `claimId`;
   `task.add`, `task.note` and the rest stay in the inbox. Recorded in the
   ADR ("Trust in both directions") and in the acceptance of package 1.
2. **High – "tasks from the owner only" does not stop prompt injection.**
   Valid: the owner's agents may create tasks from text they read elsewhere,
   and ADR 0046 says the marker is no protection. Adopted as a named risk;
   `hangar task` prints the task as a delimited data block. A stricter rule
   (only tasks the person typed) would narrow decision 6; the person kept
   decision 6 (2027-01-01).
3. **High – `server.env` is readable by every bay in the server process.**
   Valid: `EnvironmentFile=` (`setup.ts:186`) feeds the server process, bays
   run in it without a sandbox (ADR 0032, consequences). Adopted: every bay on
   a worker counts as trusted with the credentials, a separate worker process
   is a later decision. Also valid: `umask 077` (`setup.ts:249`) does not
   change the mode of an existing file; the setup sets mode 600.
4. **High – `GIT_ASKPASS` is removed by the Git wrapper.** Valid:
   `gitEnv` drops every `GIT_*` (`git.ts:13-16`). Adopted: the push adds only
   its own helper to the filtered environment.
5. **High – run record has no pull-request phase.** Valid. Adopted: phase
   `prOpened`; after a restart in `pushed` an existing pull request of the
   branch is looked up first.
6. **Medium – a fresh lease does not stop a push after a cancel.** Valid.
   Adopted: renew right before push and before the pull request; the ADR says
   this narrows the window and is no guarantee.
7. **Medium – "each once" needs deduplication on the board.** Valid.
   Adopted: `task.finish` stores the `claimId` and answers a repeat with the
   stored result; the outbox keeps an entry until an answer.
8. **Low – resolution must bind workspace and fingerprint.** Valid: the relay
   client keeps the first registration of a function known through two
   workspaces (`client.ts:650-652`). Adopted: the worker setting stores the
   workspace; a `remote:` target resolves only within it.

Rejected: none. Open: none. Codex could not run `git diff` in its sandbox and reviewed the
file as it stood; it ran no tests.
