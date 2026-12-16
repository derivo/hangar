# Review 2026-12-16 – timeout for the Linux server packaging step

Change: `timeout-minutes: 15` on `pnpm package:linux-server` in
`.github/workflows/ci.yml` and `.github/workflows/release.yml`. The step usually
takes about 1.5 minutes (measured on the last three `main` runs); in PR #89 it hung
for over 20 minutes and only a manual cancel freed the job.

Reviewer: Codex (`codex exec -s read-only`), on the uncommitted diff.

| #   | Finding                                                                                                          | Verdict                                       |
| --- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1   | P2: the CHANGELOG said the job hung "for up to six hours"; that is GitHub's job limit, not a measured hang time. | Confirmed, wording changed to name the limit. |

Codex found no problem with the syntax or placement: a step-level timeout limits
only that step. In `release.yml` a timeout fails the `linux-server` job, and the
`release` job (`needs: linux-server`) does not run.

Not checked: actionlint; the workflows run in CI on the pull request.
