# ADR 0047 – Workers: Hangar servers that work the person's board

Status: accepted 2027-01-01 (decisions of the person and the second design
review below). Package 1 (board API) implemented 2027-01-02; the others not yet. Proposed 2026-11-16. Builds on [ADR 0046](0046-workspace-inbox-and-activity-log.md)
(inbox, trust, log), [ADR 0037](0037-board-bay.md) (board over workspaces),
[ADR 0018](0018-headless-server.md) and [ADR 0041](0041-remote-linux-server.md)
(server on Linux machines).

## Context

The person wants to run AI agents on several virtual machines (for example
three), connect them to the relay and let them work the tasks the person gives
them. Most parts exist: a Hangar server without a UI on a Linux machine, set up
from the app; workspaces on the server; a board whose `task.*` functions other
instances call; claiming a task locks it for one holder. Missing are a loop that
starts an agent for a task, a way back for the result, and a rule that a worker
takes work only from its owner.

## Decision

- **A worker is a Hangar server** (ADR 0018, 0041) that is a member of the
  person's workspace and trusts exactly one member, its owner, with "accept
  automatically" (ADR 0046). It never takes work from other members.
- **The owner's board is the queue.** The owner shares the project and the
  `task.*` functions with the workspace. A worker takes only open tasks whose
  origin is the owner's instance (tasks created there, by the person or the
  owner's agents); tasks other members created are skipped. For this the board
  stores the creator of every task (`origin`, from ADR 0046).
- **Worker setting per project on the server** (agent bay, `worker` in the
  project): owner fingerprint, agent command, maximum parallel tasks (default
  1), time limit (default 60 minutes, as jobs).
- **The loop**, in the agent bay of the server: when a slot is free, on the
  owner's board state and at the latest every 5 minutes:
  1. `task.claim` the oldest matching open task (the board's lock prevents two
     workers from taking it);
  2. open a new session in its own worktree on branch `hangar/task-<id>` from
     the freshly fetched default branch (a worktree per task, so parallel slots
     never share a working tree);
  3. run the agent command non-interactively in it (for example
     `claude -p "$(hangar task)"`), `hangar task` printing the task with its
     origin;
  4. exit code 0: push the branch, `task.note` with branch and the last lines of
     the output, `task.done`; otherwise `task.note` with the error and
     `task.release`;
  5. the session stays for the person to inspect, until closed or after 7 days.
- **Results come through Git**, not the relay: the worker pushes branches to
  the project's remote with a credential that can push branches but not the
  default branch (deploy key or token, held in the password bay, ADR 0021). The
  person reviews and merges; a worker never merges.
- **Visible to the person:** the worker's sessions are shared in the workspace
  (status live), the board shows the holder `remote:<fingerprint>/…` and the
  notes, the activity log (ADR 0046) lists every claim, note and completion.
- **Running reliably:**
  - _The queue must be reachable:_ the owner's board runs in the owner's local
    server (ADR 0036), which outlives the closed app; workers wait while the
    owner is offline and retry with backoff (30 s up to 10 min).
  - _Lease instead of forever:_ a claim carries a lease of the time limit plus
    10 minutes; the worker renews it every minute (`task.note` is not used for
    this, a new `task.renew`). An expired lease makes the task open again, so a
    worker machine that dies does not hold work forever.
  - _Restart of a worker:_ on start it lists its own claimed tasks; one whose
    session still runs is resumed, any other is released with a note.
  - _Connection lost during a run:_ the run goes on; note, done and release are
    kept in a local outbox (`<data>/worker-outbox.json`) and sent once the relay
    is back, in order, each once (idempotent by task id and step).
  - _Cancelled by the owner:_ if the owner reopens, edits or deletes a claimed
    task, the worker stops the run (SIGTERM, after 10 s SIGKILL), keeps the
    branch unpushed and notes "cancelled".
  - _Limits of the provider:_ an agent exit that reports a usage limit (the
    quota read of ADR 0024 or a known exit message) releases the task and
    pauses the worker until the reported reset.
  - _Branch exists already_ (a task run twice): `hangar/task-<id>-<n>`; pushing
    never forces.
  - _Health:_ the worker publishes its state in the workspace (idle, busy with
    task, paused until, error, version); the owner sees it next to the board.
    Different protocol versions refuse with a clear message (as the bridge).
  - _Disk:_ worktrees of done tasks are removed after 7 days or when free space
    drops below 2 GB, oldest first; output logs per task stay 30 days.
- **Credentials for the agent** come from the password bay as environment
  variables (for example `ANTHROPIC_API_KEY`), never from files in the project.

## Corrections from the design review (Codex, 2026-11-16)

These override the decision above where they differ.

- **Claim per attempt.** `task.claim` changes a task only from `open` (also for
  the same holder) and returns a `claimId` together with the task's revision.
  `task.renew` and the new `task.finish` require both; a stale
  `claimId` or revision is rejected. Two slots of one worker therefore never run
  the same task, and a late message of an expired attempt changes nothing.
- **One atomic result call.** `task.finish({ claimId, outcome: "done" |
"released", note })` replaces the separate note and done/release; the outbox
  sends exactly this call, keyed by `claimId`. A rejection (stale attempt) is
  logged and dropped.
- **No push without a fresh lease.** The worker pushes only after a successful
  renew within the last 2 minutes; offline it keeps the branch local, so a task
  cancelled while it was offline never gets a pushed result.
- **Call path and rights.** A worker's agent bay calls the owner's board through
  a new manifest entry `uses: ["remote:dev.hangar.board/task.*"]`, resolved only
  to the owner from the worker setting by full fingerprint and workspace, never
  by name. Setting up the worker stores the grant on the worker side (no dialog
  on a headless server) and on the owner side the share list and the trust of
  ADR 0046.
- **Credentials on the server.** The password bay needs the desktop's keychain
  and does not run on the server. Workers read the agent's key and the Git
  credential from an environment file of the service (`EnvironmentFile=`, mode
  600, outside every project; the server removes the variables from the session
  environment except for the worker run). A server-side secret store is a later
  decision.
- **Persistent run record** `<data>/worker-runs.json` per attempt: `claimId`,
  task, session, process id, phase (`claimed`, `running`, `agentExited` with
  code, `pushed`, `finished`). After a restart: `running` without that process
  releases; `agentExited` continues with push and finish; `pushed` finishes. A
  restored shell is no proof of a running agent.

## Decisions of the person (2027-01-01)

These override the decision and the corrections above where they differ.

1. **Agent login: subscription allowed.** The agent on the worker may sign in
   with the person's subscription (for example Claude Pro or Max), through the
   path of [ADR 0041](0041-remote-linux-server.md) decision 6: the person signs
   in once in a session on the machine, the worker runs use that login. This is
   the person's choice, at their own risk (see Consequences). An API key in the
   environment file stays possible.
2. **Credentials in `server.env`** (the service's `EnvironmentFile=`, mode
   600, outside every project). Worker variables carry the prefix
   `HANGAR_WORKER_`. Two code changes follow:
   - The setup today rewrites `server.env` with `PATH` only on every run
     (`packages/bridge/src/setup.ts:247-253`). It merges instead: it replaces
     the `PATH` line and keeps every other line.
   - Sessions today inherit the whole `process.env`
     (`bays/agents/src/main/sessions.ts:805-818`). `HANGAR_WORKER_*` variables
     are removed from every session and job environment. The worker run gets
     the agent's variables with the prefix removed (for example
     `HANGAR_WORKER_ANTHROPIC_API_KEY` as `ANTHROPIC_API_KEY`).
     `HANGAR_WORKER_GIT_TOKEN` never reaches the agent process; only the loop
     uses it for push and pull request.
3. **Result: branch and pull request.** The worker pushes
   `hangar/task-<id>` (suffix `-<n>` if the branch exists on the remote, never
   forced) and then opens a pull request. It never merges. Push and pull
   request both need a fresh lease (corrections above).
   - Push over HTTPS authenticates with `HANGAR_WORKER_GIT_TOKEN` through a
     one-shot `GIT_ASKPASS` helper; the token is never written into the remote
     URL or `.git/config`. An SSH remote uses the machine's key.
   - Pull request: GitHub REST with `fetch`
     (`POST /repos/<owner>/<repo>/pulls`, head the task branch, base the
     default branch, title the task title, body task id, worker name and the
     note). GitHub only for now, no `gh` dependency. Other hosts: push only,
     the note says so. A failed pull request does not undo the push; the note
     names the branch and the error.
   - The token needs write access to contents and pull requests of that one
     repository. It cannot be kept away from the default branch by itself: a
     branch protection or ruleset on the default branch is required (setup
     docs name it).
4. **Defaults:** 1 slot, 60 minutes per task; both changeable per project in
   the worker setting.
5. **Cancel by editing.** The board gains an edit function (title,
   description): UI channel `edit` and `task.edit` (for agents the rules of
   `task.note`; from another instance an inbox function, ADR 0046). A worker's
   running task is cancelled when the owner edits, reopens or deletes it. The
   worker learns it from its next `task.renew` (rejected: revision changed,
   claim gone or unknown task), so within one minute.
6. **`origin` for every task.** Today only tasks of remote callers carry
   `origin` (`bays/board/src/main/board.ts:9-14,40`,
   `bays/board/src/main/index.ts:64-68`); local ones only `createdBy`
   (`board.ts:38`). Local tasks get `origin` with the instance's own name and
   fingerprint (the identity of ADR 0011; with a local server the same
   identity, ADR 0036) and no workspace. The worker takes only tasks whose
   `origin.fingerprint` is the owner's fingerprint from the worker setting.
   Tasks stored before this change have no `origin` and are never taken.
7. **Job runner: SIGTERM first, for all jobs.** Today a kill sends SIGKILL to
   the process group at once (`bays/agents/src/main/job-process.ts:60-75`).
   It sends SIGTERM to the group and SIGKILL after 10 s, for every job, not
   only worker runs.
8. **Owner-side rights stored at setup.** `task.list`, `task.claim` and
   `task.renew` are not inbox functions; for a remote caller the bus asks the
   stored rule or the dialog (`packages/bus/src/bus.ts:336-350` and after).
   Setting up the worker stores on the owner an allow rule for exactly the
   worker's subject (`remote:<full fingerprint>/dev.hangar.agents`) and the
   board's non-inbox `task.*` functions, together with the share of the
   project. An allow rule does not open inbox functions (`bus.ts:337-339`);
   see "Trust in both directions".
9. **Order:** this ADR first, then the PR packages of the plan. A check-in with
   the person after at most three PRs.
10. **Tests:** a container test with a stub agent until the end; a real run on
    virtual machines last.

### Trust in both directions

- **Worker trusts owner.** ADR 0046 defers the trust option at server join to
  this ADR (`docs/adr/0046-workspace-inbox-and-activity-log.md:117-119`).
  Worker setup sets "accept automatically" on the worker for the owner's
  fingerprint and nobody else.
- **Owner and the worker's results (decided 2027-01-01).** `task.finish`
  stores a note, so by the ADR 0046 correction it would be an inbox function,
  and an allow rule does not pass inbox functions (`bus.ts:337-339`). The
  person chose an exception to ADR 0046 for `task.finish` only: it is not
  marked `inbox` in the manifest, so the allow rule of decision 8 covers it,
  and its handler accepts only the caller that holds the task's current
  `claimId` (otherwise rejected, nothing stored). The note is bounded (2,000
  characters) and carries `origin` from the authenticated caller. Everything
  else the worker might send (`task.add`, `task.note`, `task.done`,
  `task.edit`) stays in the owner's inbox; the owner does not trust the
  worker. Rejected: trusting the worker (it could add tasks and notes without
  approval) and queuing every result (one accept per task).

## State of the code (2027-01-01)

Checked against `main`; what the loop must not assume.

- **Holder identity.** The relay never sends a session id
  (`packages/relay/src/client.ts:694-714`, the caller it builds at `:755-761`
  has none), so the board names every remote holder `remote:<fp>/`
  (`bays/board/src/main/index.ts:61`). All slots of one worker are the same
  holder. The `claimId` is the real identity of an attempt.
- **Claim.** `claim` today rejects only `done` (`board.ts:103-107`); the same
  holder may claim a task in `doing` again. There is no revision (only
  `updatedAt`), no `claimId`, renew, release, finish or lease. Remote holders
  are never freed (`index.ts:90-91`); only the person reopens them.
- **Remote `uses`.** The manifest schema accepts only exact
  `<bay-id>/<function>` (`packages/sdk/src/manifest.ts:101-110`), the host
  compares exactly (`packages/host/src/bay-runtime.ts:208-215`), and ADR 0032
  allows no patterns. A remote bay is registered as
  `remote.<name slug>-<fingerprint>.<bay-id>` (`packages/relay/src/client.ts:90-97,622-650`),
  so its id changes with the display name. New code: exact entries
  `remote:dev.hangar.board/<function>` (one per function, no wildcard);
  `ctx.call` resolves `remote:` targets to the registered bay of the owner
  fingerprint from the worker setting and refuses every other fingerprint.
- **Worktree.** A worktree session gets the fixed branch `hangar/<id8>`
  (`bays/agents/src/main/sessions.ts:405`) and `addWorktree` runs no fetch
  (`bays/agents/src/main/git.ts:51-59`). The loop needs a branch name of its
  own and a fetch of the default branch before the worktree.
- **Output.** `startJobProcess` keeps only the last output line, 200
  characters (`bays/agents/src/main/job-process.ts:23-31`). The note needs the
  last lines (at most 20 lines, 2,000 characters, the board's note limit).
- **Usage limits.** `claude -p` runs without the statusline, so the quota of
  ADR 0024 is not available in a worker run. A limit is detected from the
  exit code and the output message (a known message per agent client,
  including its reset time). A run that hits a limit releases the task and
  pauses the worker until the reset; without a readable reset time for 60
  minutes. An unknown message counts as failure.

## Corrections from the second design review (Codex, 2027-01-01)

These refine the decisions of 2027-01-01; review record
[2027-01-01-workers-adr.md](../reviews/2027-01-01-workers-adr.md).

- **Renew right before push and pull request.** Instead of "a renew within the
  last 2 minutes", the worker renews immediately before the push and again
  before opening the pull request; a rejected renew stops there with a note.
  This narrows the window for a cancel, it is no guarantee: an edit between
  the renew and the push still lets a branch reach the remote, never a merge.
- **Pull request in the run record.** New phase `prOpened` with the URL
  between `pushed` and `finished`. After a restart in `pushed` the worker
  first looks for an open pull request of the task branch
  (`GET /repos/<owner>/<repo>/pulls?head=<owner>:<branch>`) and creates one
  only if there is none.
- **`task.finish` is idempotent per `claimId`.** The board stores the
  `claimId` of a finished attempt; a repeat answers the stored result. The
  outbox keeps an entry until an answer or a rejection, so a lost answer is
  sent again without a second note.
- **Push through the Git wrapper.** `gitEnv` removes every `GIT_*` variable
  (`bays/agents/src/main/git.ts:13-16`), `GIT_ASKPASS` included. The push adds
  only its own `GIT_ASKPASS` (a helper file, mode 700, in a temporary
  directory, removed after the call) to the filtered environment.
- **Resolution by workspace and fingerprint.** The worker setting stores the
  owner's workspace and full fingerprint. A `remote:` target resolves only to
  a bay registered for that peer in that workspace (the relay client keeps
  the first registration when a function is known through two workspaces,
  `packages/relay/src/client.ts:650-652`); membership and share are checked by
  the owner as today.
- **Credentials and bays.** Filtering the session and job environment does
  not hide `server.env` from code in the server process: bays run in it
  without an operating system sandbox (ADR 0032). On a worker every bay is
  therefore trusted with the credentials; the server image carries only
  bundled bays. A separate worker process is a later decision. The setup
  sets mode 600 on an existing `server.env` too (`umask 077` at
  `packages/bridge/src/setup.ts:249` covers only a new file).
- **Prompt injection stays a risk** (the person kept decision 6 on
  2027-01-01: all tasks whose origin is the owner's instance, not only those
  the person typed). Tasks from the owner's instance include
  tasks the owner's agents created, possibly from text they read elsewhere.
  `hangar task` prints title and description as a delimited data block with
  the line of ADR 0046; the marker is no protection. The agent runs with the
  rights of the server user in the project; the Git token is kept out of its
  environment (decision 2), the agent's own key is not.

## Decided by Dennis (2027-01-02, package 1)

Open questions of the board API (PR #108); these override the sections above
where they differ.

1. **No origin without an identity.** Tasks added while the instance has no
   workspace identity (no workspaces, e.g. relay keys that cannot be
   decrypted) carry no `origin` and are never worker work. No back-fill: the
   board cannot tell them from tasks stored before this ADR.
2. **An edit reopens a claimed task at once.** When the person (or anyone but
   the holder) edits a task in progress, it is open again and the claim is
   gone; the worker's next `task.renew` is rejected (`Stale claim`). The holder
   editing its own task keeps it.
3. **Default lease for remote claims.** A claim from another instance without
   `leaseSeconds` gets 70 minutes (the default time limit of 60 minutes plus
   10). Local claims without `leaseSeconds` keep no lease (ADR 0037: the end
   of the session frees them).
4. **No `task.release`.** Releasing is `task.finish` with `outcome:
"released"`; the first draft's `task.release` in the loop above is
   replaced by it.

## Alternatives

- **A scheduled job per machine** (`claude -p "take the next task"` every few
  minutes): no lock handling, no branch per task, no rule about the origin; the
  agent itself decides what to take.
- **Handovers to the workers instead of a board:** the owner would have to pick
  a worker per task; no load sharing, no lock.
- **Workers connected to the owner's desktop directly:** needs the desktop
  online and reachable; the relay already solves that.

## Consequences

- Workers run with the owner's trust: an owner's task is carried out without a
  person on the machine. Tasks come from the owner's instance only; the inbox
  keeps everyone else out. Text the owner's agents put into tasks is still a
  prompt-injection path (second review). A worker machine holds nothing but
  the project and its credentials.
- The person chose subscription login for workers (decision 1). Using a
  personal subscription on unattended machines, several of them for parallel
  automated work in particular, may break the provider's terms; not checked.
  It is the person's risk. API keys or business plans stay possible through
  `server.env` and need no code change.
- Usage limits of a subscription hit workers harder than a person; limit
  detection from the exit message is therefore part of the loop, not an
  extra.
- The board gains `origin` for every task, `task.edit` with an edit form in
  the UI, a revision, `claimId`, a lease, `task.renew` and `task.finish`
  (`task.release` of the first draft is folded into `task.finish`; ADR 0037
  rejected release for local agents). `docs/mcp.md` and the board's
  `CLAUDE.md` change.
- The job runner's SIGTERM grace changes every job, not only workers: a job
  that ignores SIGTERM ends 10 s later than today.
- The setup keeps lines in `server.env` it did not write; removing a key is a
  manual edit.
- Windows workers are not planned (the agent bay finds no processes there, the
  server runs on Linux).

## Plan

Replaces the plan of 2026-11-16. Requires ADR 0046 (done). One PR per package;
each: red test first, Codex review, record in `docs/reviews/`, docs in the same
PR. Check-in with the person after at most three PRs (after package 3).

0. **This ADR** accepted, decisions recorded. _Done when:_ merged.
1. **Board API.** `origin` for every task; revision; `task.edit` and the UI
   edit form; claim only from `open` with `claimId` and revision; `task.renew`
   with lease, `task.finish` (not an inbox function, only with the caller's
   current `claimId`); expired lease opens the task again; renew rejected
   after edit, reopen, delete. _Done when:_ unit tests per rule (including
   `task.finish` of an untrusted remote caller runs without the inbox with a
   valid `claimId` and is rejected with a stale or foreign one, while
   `task.add` and `task.note` of the same caller are queued),
   board relay integration test green, component and E2E test of the edit
   form (edge-case matrix, axe light/dark).
2. **`hangar task`** in the CLI: prints the run's task with origin and the
   untrusted-input line of ADR 0046. _Done when:_ CLI test green.
3. **Worker setting and environment.** Worker setting per project (owner
   fingerprint, command, slots 1, time limit 60 min); remote `uses` entries
   resolved by fingerprint; trust at join on the worker; allow rule and share
   on the owner; setup merges `server.env`; `HANGAR_WORKER_*` removed from
   session and job environments; UI on the paired desktop. _Done when:_ unit
   tests (resolution refuses another fingerprint or workspace and a renamed
   instance keeps working, merge keeps keys and sets mode 600, sessions see no worker variable), component
   tests of the setting.
4. **Loop**, in several PRs:
   - 4a **Job runner:** SIGTERM, SIGKILL after 10 s, for all jobs; last lines
     of the output. _Done when:_ job-process tests for a process that ignores
     SIGTERM and one that exits on it.
   - 4b **Core:** claim, fetch, worktree on `hangar/task-<id>[-<n>]`, run,
     renew right before push and before the pull request, pull request (GitHub
     REST, existing one found after a restart), `task.finish` idempotent per
     `claimId`, run record with `prOpened`. _Done when:_ unit tests with a fake board, fake clock, fake
     GitHub and a temporary repository (`mkdtemp`, rule 8).
   - 4c **Resilience:** renew and cancel, outbox, restart recovery per phase,
     usage-limit pause, disk cleanup, health state. _Done when:_ one unit test
     per case.
5. **Integration test** in `apps/relay`: owner with board, two workers; four
   tasks, each done once, branches in a temporary bare repository, a task of a
   third member skipped; relay restart during a run, a worker killed, the
   owner edits a running task. _Done when:_ green in CI.
6. **Container test:** worker in the server image with a stub agent command.
   _Done when:_ `pnpm` script green locally and in CI.
7. **Docs:** `docs/server-operations.md` (setting up a worker, token scope,
   branch protection), `docs/mcp.md`, CHANGELOG, STATUS. _Done when:_ claims
   checked against the code.
8. **Real run** at the end: public relay, worker virtual machines, ten tasks,
   result pull requests reviewed by the person.
