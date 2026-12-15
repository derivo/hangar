# ADR 0053 – Status after an answer

Status: accepted (basis: [ADR 0008](0008-cli-and-hooks.md),
[ADR 0035](0035-background-status.md))

## Context

Claude Code asks a question (`AskUserQuestion`) or shows a permission prompt;
the `Notification` hook (`permission_prompt`) sets `waiting`. After the person
answered, the status stayed `waiting` until `Stop` or the next prompt.

Measured with an interactive `claude` (2.1.347, 2026-12-15) and hooks that log
every event in a temp folder:

- `AskUserQuestion`: `PreToolUse`, `PermissionRequest`, `Notification`
  (`permission_prompt`), after the answer `PostToolUse` (`AskUserQuestion`).
- Permission prompt for `Bash`, approved: the same three before, then
  `PostToolUse` only when the command has finished (a 20 s `sleep` gave it 20 s
  after the approval). No hook fires at the moment of approval.
- Denied ("No" or `Esc`): `Interrupt` with `reason: "permission_denied"`; the
  turn ends without `Stop` ("What should Claude do instead?").
- None of these fires `UserPromptSubmit`. `PreToolUse` fires before the prompt,
  so it cannot mark the answer.

## Decision

- `PostToolUse` and `PostToolUseFailure` (no matcher: any tool can need
  approval) call `hangar --quiet status working --from waiting`, with
  `async: true`, so Claude Code does not wait after each tool call.
- `Interrupt` calls `hangar --quiet status done --from waiting`: a denial ends
  the turn. An `Esc` while the agent works leaves the status as before.
- `session.setStatus` gets an optional `from`: the status changes only when the
  session currently has that status; otherwise the call is a no-op. The CLI
  passes it with `--from <status>`.
- Running sessions get the hooks when their shell starts again: the agent bay
  rewrites `.claude/settings.local.json` on every shell start (ADR 0008), for
  example after a Hangar restart or "Restart" of the session. No migration.

## Consequences

- Every tool call starts one `hangar` process in the background and one bus
  call; outside `waiting` it changes nothing. A `matcher` cannot narrow this
  down, because any tool can be the one that waited for approval.
- For an approved long-running command the status stays `waiting` until the
  command ends.
- A subagent whose tool ends while a prompt is still open sets `working` too
  early; the next prompt sets `waiting` again after its notification.
- `Interrupt` needs Claude Code 2.1.335 or later; without it a denial leaves
  `waiting` until the next prompt, as before. How older versions treat the
  unknown event in the settings was not tested.
