# ADR 0052 – Member list versions bounded by their issue time

Status: accepted. Tightens ADR 0011 (trust between instances); wire format unchanged.

## Context

A member list (ADR 0011) counts only if its `version` is higher than the one an
instance or the relay holds, and `version` only had to be a safe integer. A
member could therefore sign a valid list with `version: Number.MAX_SAFE_INTEGER`.
No later list can be newer, so nobody could ever revoke that member again: not
through the relay, which applies the same rules, and not at an instance that got
the list directly with an `announce`. Lead from the security audit of
2026-11-17 (`docs/STATUS.md`).

A limit on the step between two versions was considered first. It stops the jump
at the relay, but an instance that was offline sees only the newest list, and a
member can raise the version by the full step with every list: an offline
instance would then refuse every later list, including revocations.

## Decision

- **A list's version is at most its issue time in milliseconds**
  (`version <= Date.parse(issued)`), checked in `invalid()` of
  `packages/relay/src/members.ts`. Every check uses it: `new Workspace` (first
  and stored lists), `accept` (lists from the relay and from `announce`) and the
  relay, which validates with `Workspace` as before. A list that breaks it is
  refused with "invalid version" (relay: "Invalid member list").
- The bound depends only on the list itself, so an instance accepts the newest
  list however many versions it missed.
- Since `issued` may be at most 5 minutes ahead (`CLOCK_TOLERANCE_MS`), a member
  can push the version at most that far ahead of the clock. The next honest list
  (`version + 1`, issued now) is then valid at the latest 5 minutes later; a
  revocation in that window fails with "Invalid member list" and works when
  tried again. Reaching `Number.MAX_SAFE_INTEGER` would take about 285 000 years.

## Consequences

- Lists that Hangar drafts (`version + 1`, `issued` now) always satisfy the
  bound; existing workspaces, stored lists and pairings stay valid.
- Instances and relays without this change still accept such a list; the bound
  protects a workspace once the relay is updated (it refuses the list for
  everyone) and each instance once it is updated (it refuses the list from
  `announce`).
- A stored list that already holds such a version (the attack happened before
  the update) is refused on start like any invalid stored list: the connection
  to that relay fails with "Member list rejected: invalid version" until the
  workspace is removed from the stored state and set up again. Accepted, since
  it needs the attack to have happened already.
- Not covered: a revoked member that renews its trust through a member it added
  while the relay withholds the revocation. Accepted as a known limit
  (addendum 2026-12-15 in ADR 0011).
