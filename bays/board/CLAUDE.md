# bays/board – Board (`dev.hangar.board`)

Tasks per project of the agent bay in three columns: open, in progress, done
(ADR 0037). The person and agents share them.

## Structure

- `manifest.json` – eight `task.*` functions (`openToAgents`, `remote`), `uses`
  `dev.hangar.agents/session.info` and `project.list` (both `bayOnly`).
- `src/main/board.ts` – `Board`: tasks in `<dataDir>/board.json`; `add`,
  `claim`, `renew`, `finish`, `edit`, `note`, `done`, `reopen`, `remove`,
  `sessionEnded` (tasks in progress of the session back to open). Errors
  `Unknown task`, `Task is done`, `Task is claimed already`, `Task is taken by
session X`, `Stale claim`, `Task changed`.
- `src/main/index.ts` – bus functions (zod, no control characters; title 200,
  description 4000, note 2000), project and name via `session.info`. Only
  agent sessions of the agent bay and other instances may call. Other
  instances name `project` (name of a shared project from
  `project.list`, `shared: true`); otherwise `No such shared project`, with two shared
  projects of the same name `Project name is ambiguous`. UI channels `state`,
  `projects` (`null` if the agent bay does not answer), `add`, `edit`, `reopen`,
  `done`, `remove`; event `state`. Tasks leave the bay without `claimId` and
  `finished` (`view`); only `task.claim` returns the claim id.
- `src/ui/` – project choice (in `localStorage`), three columns with cards;
  "Add a task" at the end of the column "Open" opens the form "New task"
  as a card (focus on the title, Esc or "Cancel" closes it, it stays open
  after adding). Asks `projects` anew every 3 s (the view loads at
  app start and gets no visibility event), never two questions at once.
  "Bearbeiten" on every card turns it into the form "Aufgabe bearbeiten"
  (focus on the title, Esc or "Abbrechen" closes it, focus back on the button).

## Functions

| Function      | Effect                                                   |
| ------------- | -------------------------------------------------------- |
| `task.list`   | tasks of the session's project, `status?` filters        |
| `task.add`    | new open task (`title`, `description?`)                  |
| `task.claim`  | takes an open task, returns `claimId`; `leaseSeconds?`   |
| `task.renew`  | extends the lease of the attempt (`claimId`, `revision`) |
| `task.finish` | ends the attempt: `done` or `released`, `note?`          |
| `task.note`   | note on a task that no other session has                 |
| `task.done`   | done, `note?`; not for tasks of another session          |
| `task.edit`   | `title?`, `description?`; rules of `task.note`           |

## Pitfalls

- With a local server the board runs there (`IN_SERVER` in
  `apps/desktop/src/main/index.ts`), otherwise it would not see the sessions.
- `session.info` and `project.list` are in `uses` and are not sensitive:
  no permission dialog (ADR 0032, addendum); `e2e/secrets-board.spec.ts` checks
  that none opens. A block in the settings still applies (then
  "The agent bay is missing").
- Failed actions appear as a message above the columns; if the
  project query fails (connection to the server gone), the next round asks again.
- Other instances (ADR 0037, addendum): the holder is
  `remote:<fingerprint>/<session>`, name `<fingerprint, 16 characters> (<workspace>)`.
  The relay carries no session, so a task practically belongs to the
  instance. `session.info` does not know these holders; they therefore are never
  freed automatically – the person reopens them in the UI.
  Integration test over a real relay: `apps/relay/src/board.integration.test.ts`.
- A double click on add, done, reopen, delete takes effect once
  (ADR 0028, `e2e/chaos.spec.ts`).
- Workers (ADR 0047): `origin` for every task (this instance from `ctx.instance`
  for the person and own agents, without workspace; missing without
  workspaces and on older tasks, which workers never take). `revision` counts
  changes of title, description and status, not notes or renews. A claim is
  an attempt with a `claimId`; `renew` and `finish` check claim id, holder and
  revision (`Stale claim`, `Task changed`). A lease runs out lazily: every
  `list`/`get` first opens tasks whose `leaseUntil` is reached. A remote claim
  without `leaseSeconds` gets 70 minutes; a local one without it never runs out
  (decided by Dennis 2027-01-02). `finish` stores claim id and answer
  in `finished`; a repeat gets that answer again, without a second note.
  There is no `task.release`: `finish` with `released` does it (ADR 0047,
  Consequences). An edit by anyone but the holder (the person in the UI) opens
  a task in progress again and drops the claim, so the worker's next renew
  fails (`Stale claim`); the holder's own edit keeps it. Tasks added without
  `ctx.instance` stay without origin, no back-fill (decided by Dennis
  2027-01-02).
- `task.finish` is not an inbox function although it writes a note (ADR 0047,
  "Trust in both directions"): it only works for the caller holding the current
  `claimId`.
- `task.add`, `task.note`, `task.done` and `task.edit` are inbox functions (ADR 0046): a remote call arrives only after the person accepted it (or at once from a trusted member). Tasks and notes of another instance carry `origin` from the authenticated caller; `executionId` dedupes a repeated accepted call.
