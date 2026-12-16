# Review: relay and server hardening (2026-12-13)

Reviewer: Codex (`codex exec -s read-only`). Two rounds, because the diff touches
authentication and the trust model. Both rounds reviewed the diff of branch
`fix/relay-server-hardening` against `main` (PR #82).

## Context

The security audit of 2026-11-17 (`main` at 2c19132) left five open leads in
`docs/STATUS.md`:

1. The relay kept WebSocket connections that had not signed in, with no
   deadline and no cap.
2. The server's `/health` checked no `Host` header (DNS rebinding).
3. A member could freeze the member list at `Number.MAX_SAFE_INTEGER`.
4. A revoked member could renew its trust through a member it added.
5. The `shell:*` IPC handlers did not check the sender.

This branch fixes 1, 2, 3 (ADR 0052) and 5. Lead 4 stays open (see below).

## Findings

Round 1 (on commit 43a6ced):

- **P2, fixed:** a global cap of 100 unauthenticated connections let one
  source lock everyone out. The cap is now per remote address.
- **P2, fixed:** any self-generated key can sign in, so signing in alone
  bypassed the deadline and the cap. A place is now freed only by being in a
  workspace: on `ready` as a member, after `create` or after `join`.
- **Test gap, fixed:** the version test built the revocation by hand. It now
  uses `draft`/`next` after the highest allowed version.

Round 2 (on commit 097be86):

- **P1, fixed (confirmed):** a connection dropped for a full address was
  terminated before its `error` listener existed. A broken frame sent with the
  upgrade then raised an unhandled `error` ("invalid opcode 3"), which ends the
  process. The listener is now set first. The test
  `survives a broken frame sent along with the upgrade while the address is
full` shows the unhandled error without the fix and passes with it.
- **P2, kept:** behind a shared address (NAT), anyone there can sign in with 10
  fresh keys, hold every place and lock out the other instances at that address,
  members included, because a place is taken before the key is known. Every cap
  per source has this limit. A lifetime for connections outside any workspace
  would not help, since the places refill at once. Recorded in
  `apps/relay/CLAUDE.md`.

Checked in both rounds with no finding: the version bound covers the
constructor, stored lists, relay updates and `announce`. `/health` keeps SSH
tunnels and the container healthcheck working, `/connect` already checks
`Origin`, and MCP requires a token. Every production `shell:*` registration
goes through the wrappers. No timer leak and no double decrement on
close, replacement or revocation.

## Lead 4: open, needs a decision

Codex agrees (round 1) that with the current trust model the colluding pair
cannot be told apart locally. Member M adds a second key M2. While the relay
withholds M's revocation, M2 signs renewals that vouch for M, and M vouches for
M2. Two honest members A and B do exactly the same. Rules that would stop the
pair break two-member workspaces:

- Do not let an added member vouch for the member who added it: B never vouches
  for A.
- Let lists vouch only from non-expired signers, or cap a new member's
  freshness at its adder's: no root ever gets fresher, so a pair freezes at its
  founding time.

A forking relay could also accept B's own renewals, which already vouch for M at
B without any M2. Options:

- **A. Accept and document:** the 7-day bound holds against a revoked member
  alone, not against one with a second key it added while it was trusted. No
  code change.
- **B. Every instance confirms new members itself** (fingerprint over a second
  channel, as on join). A list's new member counts at an instance only after the
  person there confirmed it, so M2 needs a person at B. This costs one
  confirmation per member per instance; existing members would be treated as
  confirmed.
- **C. Explicitly confirmed renewal anchors** (Codex's suggestion): only
  members a person confirmed may extend others. This changes delegated trust and
  availability.
- **D. A second path for revocations** that the relay does not control: a
  bigger change.

Recommendation: A now, since workspaces are small and their members are known.
B once workspaces include instances that people do not know directly.

Decision (2026-12-15): A. Documented as a known limit in ADR 0011 (addendum),
`docs/concept-relay.md`, `packages/relay/CLAUDE.md` and `docs/STATUS.md`; B
stays the possible later fix.

## Verification

- Red, then green: `drops a connection that does not sign in before the
deadline`, `keeps at most a few connections per address that are in no
workspace yet`, `survives a broken frame sent along with the upgrade while the
address is full`, `a member cannot freeze the list at the largest version and
so block its revocation` (`apps/relay`, `packages/relay`), `answers /health
only for a loopback Host header (no DNS rebinding)` (`apps/server`) and
  `never reaches the shell's channels, only the shell window's own page does`
  (`apps/desktop`).
- `pnpm lint` and `pnpm typecheck` exit 0. `pnpm test` passed 1865 of 1869
  (4 skipped) on 43a6ced. Later local runs, under a load average of about 50,
  failed `connections.test.ts` ("Not connected", the known SSH flake) and
  `check-proxy-addon.test.ts` (timing). Both also fail with `server.ts` from
  `main` and are untouched by this diff; CI decides.
- `pnpm test:e2e`: 83 passed, 2 skipped, 1 failed (`agent-icon.spec.ts`,
  60 s timeout). It passed on its own rerun together with `workspaces.spec.ts`,
  against a relay rebuilt from this branch.
