# ADR 0051 – Projects without Git

Status: accepted. Changes the specification (§ Glossary: "Project").

## Context

The agent bay accepted only folders inside a Git repository: `addProject` called
`repoRoot`, which threw "Not a Git repository: …" for any other folder. Since
ADR 0022 a new session starts in the project folder and needs no worktree, so
Git is no longer required to run a shell. The person wants to start terminals in
plain folders such as `~/code/temp` (2026-12-03).

## Decision

- **Any folder is a project.** `addProject` first resolves the real path of the
  given folder (symbolic links and `..` resolved; a missing path or a file →
  "Not a folder: …"). If the folder lies in a Git repository, the project is the
  repository root as before (a sub folder still resolves to the root). Otherwise
  the project is the folder itself and is stored with `git: false`. "Otherwise"
  means git fails and no folder from the given one up to the file system root
  contains `.git`; if one does (dubious ownership, a broken `gitdir`), git's
  error is shown and nothing is added, because git's messages depend on the
  locale and cannot tell the cases apart.
- **Duplicate check unchanged:** the stored path (repository root or real path)
  is compared after `resolve`, so a folder is added once, however it is spelled.
- **Sessions without Git** run in the folder (`place: 'project'`, ADR 0022).
  Worktree sessions and therefore handovers (ADR 0031) need Git: the main part
  refuses them with "Project has no Git repository" (English, bus error, ADR 0009).
  `info/exclude` is not written; `.mcp.json` and the Claude Code hooks are
  written as in any project folder.
- **Git state is not offered:** `projectDetails` returns no worktrees and no
  orphaned branches without calling git, so `deleteBranch` refuses every branch.
  The project overview hides the columns "Changes" and "New commits" and the
  section "Orphaned branches" and explains instead: "Not a Git repository:
  sessions run in the folder; there are no worktrees, changes or branches here."
  (German and English), also while the project has no session yet. The branch column shows "Project folder" as for every
  session in the project folder.
- **The server check stays:** on a server `checkedFolder` (`apps/server`) still
  limits the path to `--root` and refuses a repository whose root lies outside;
  a plain folder below a root is accepted.

## Limits

- The flag is set when the project is added. A folder that becomes a repository
  later (`git init`) stays a project without Git until it is removed and added
  again; a repository that loses `.git` stays a Git project whose git calls fail
  as they did before.
- If git cannot run at all, every folder is added as a project without Git.

## Alternatives

- **Detect Git on every call** instead of storing a flag: more git calls in every
  overview refresh and session start, and the UI would learn it only through
  `projectDetails`. Rejected for now; the stored flag is enough for the request.
- **A temporary repository (`git init`) in the folder:** changes the person's
  folder. Rejected.
