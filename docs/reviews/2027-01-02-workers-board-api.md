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

## Decided by Dennis 2027-01-02

The open points below and finding 3 went to the person; recorded in ADR 0047,
"Decided by Dennis (2027-01-02, package 1)":

1. Finding 3: tasks without a workspace identity keep no origin, no back-fill.
2. An edit by anyone but the holder opens a claimed task again at once (was:
   keeps the claim). Tests: `index.test.ts` "rejects renew and finish after an
   edit…" (now `Stale claim`) and "edits title and description…" (person's
   edit reopens, holder's keeps); relay test "gives remote claims a default
   lease, cancels an attempt the person edits…"; `App.test.tsx` "keeps the
   focus on the card when the edit opens the claimed task again";
   `e2e/secrets-board.spec.ts`.
3. Remote claims without `leaseSeconds` get 70 minutes; local ones keep no
   lease. Tests: `index.test.ts` "opens a task again once its lease ran out",
   the relay test above.
4. No `task.release`; the outdated mention in the ADR's first corrections is
   removed.

## Readings of the ADR before the decisions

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

Second Codex pass (codex-cli 0.180.0) on the delta of these decisions: no finding.
