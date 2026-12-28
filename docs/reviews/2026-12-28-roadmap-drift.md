# Review: roadmap drift for ADR 0041 (2026-12-28)

Scope: `docs/roadmap.md`, section "Noted, not yet planned", bullet "Server on a
Linux machine, set up from the app"; phase 21 parked in `docs/roadmap.md` and
`docs/STATUS.md`. Documentation-only change.

Reviewer: Codex (`codex exec -s read-only`, codex-cli 0.180.0).

## Drift

The bullet said "Four steps, none done yet." `docs/STATUS.md` ("Server on Linux
machines, step 1", "step 2", "steps 3 and 4") and the step list in
[ADR 0041](../adr/0041-remote-linux-server.md) ("Implementation in steps", each
step marked done) record all four steps as done.

## Checked against the code

- Step 1: `pnpm package:linux-server` (`package.json`, runs
  `scripts/linux-server-package.mjs`), container test `pnpm test:linux-server`.
- Step 2: setup over SSH in `packages/bridge/src/setup.ts`, checks in
  `docker/linux-machine/setup.check.ts` (`pnpm test:linux-setup`).
- Step 3: build comparison `serverUpdate` in `apps/desktop/src/main/host.ts`,
  `uninstallServer` in `packages/bridge/src/setup.ts`.
- Step 4: setup from the app in `docs/server-operations.md`.

## Change

The bullet is marked **implemented** (as the "Sort bays in the sidebar" bullet
is), names the four steps and points to STATUS.md for evidence and what is not
checked.

## Rest of the roadmap

Scanned for other contradictions with `docs/STATUS.md`: phase 21 "Open" (where
index and packages are published is still undecided, STATUS agrees), ADR 0047
"proposed" (the ADR says proposed, STATUS says the trust option at join comes
with it), the ADR 0046 section. No contradiction found, nothing else changed.

## Codex findings

None. Codex checked the diff against STATUS.md, ADR 0041,
`docs/server-operations.md` and the named code, and scanned the rest of the
roadmap against STATUS.md. It did not run tests.

## Addition: phase 21 parked

Decision of 2026-12-28: bays ship with the app, no separate bay updates for now.
Phase 21 in `docs/roadmap.md` gets a "Parked" line; where the index would be
hosted (GitHub Pages, a release, a branch or a separate repository) stays open.
`docs/STATUS.md` names phase 21 twice (installation of phase 20 and "Open from
0012"); both now say parked.

Codex findings: none. Codex checked the edits against the rest of the roadmap,
STATUS.md and the registry ADRs for places that still present phase 21 as a
next step.
