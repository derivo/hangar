# Review: board API for workers, ADR 0047 package 1 (2027-01-02)

Scope: `bays/board` (origin for every task, revision, `claimId`, lease,
`task.renew`, `task.finish`, `task.edit`, edit form), `ctx.instance`
(`packages/sdk`, `packages/host/src/bay-runtime.ts`, `apps/server/src/server.ts`,
`apps/desktop/src/main/index.ts`), tests and docs. Against
`docs/adr/0047-workspace-workers.md` (Plan item 1).

Reviewer: Codex (`codex exec -s read-only`, codex-cli 0.180.0), one pass over the
uncommitted diff against `origin/main` (37b321e).

## Codex findings

1. **P2 – a repeated `task.finish` of an ended attempt answered the task as it
   is now, not the stored result.** Valid: `board.ts` kept only claim id and
   outcome; after a release and a new claim, a late repeat answered `doing`,
   against "a repeat answers the stored result" (second review). Adopted:
   `finished` keeps the answer of the attempt and a repeat returns it.
   Test: `index.test.ts` "answers a late repeat of a finished attempt with its
   stored result"; the relay test now expects the stored answer.
2. **P2 – a lease was still valid at its exact deadline.** Valid (`<` instead
   of `<=`); a renew at that instant extended it. Adopted: a lease ends at
   `leaseUntil`. Test: "opens a task again once its lease ran out" checks the
   exact deadline.
3. **P2 – tasks added while the instance has no identity keep no origin.**
   True as described: `ctx.instance` exists only where the host has workspaces
   (no relay keys, e.g. a `pass:` key without its passphrase). Such tasks can
   never be taken by a worker, like tasks stored before the change (decision
   6). Not changed: whether to fill in the origin later needs a decision of the
   person (the board cannot tell these tasks from older ones). Reported as an
   open question.

Codex found no race in claim/renew/finish (the board's changes are
synchronous), no path around the inbox for `task.add`, `task.note`,
`task.done`, `task.edit`, and no leak of `claimId` (list, UI state and events
go through `view`).

## Readings of the ADR, open for the person to confirm

- No `task.release` function: the ADR's Consequences fold it into
  `task.finish` with `outcome: "released"`.
- The lease length comes from the caller (`leaseSeconds`, 60 to 86400 on
  `task.claim`), since only the worker knows its time limit; a claim without
  it never runs out (local agents and remote callers of today keep ADR 0037's
  behavior).
- `revision` counts changes of title, description and status, not notes and
  renews, so a note does not cancel an attempt.
- An edit keeps the claim and changes the revision (the ADR names "revision
  changed" next to "claim gone"); the task stays in progress until its lease
  runs out or the person reopens it.
