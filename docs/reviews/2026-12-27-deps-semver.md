# Review: semver override (2026-12-27)

Scope: open Dependabot alert 42 on `pnpm-lock.yaml`. Change: new override
`semver@>=7.0.0 <7.8.6: 7.8.6` in `pnpm-workspace.yaml` and the resulting
`pnpm-lock.yaml`. Follows [2026-12-22-deps-plist.md](2026-12-22-deps-plist.md).

Reviewer: Codex (`codex exec -s read-only`).

## Alert and fix

| Alert       | Advisory            | Package, vulnerable range | Before | After | Fix                                         |
| ----------- | ------------------- | ------------------------- | ------ | ----- | ------------------------------------------- |
| 42 (medium) | GHSA-rfgr-cjwv-66j6 | semver >=7.0.0 <7.8.6     | 7.7.4  | 7.8.6 | new override `semver@>=7.0.0 <7.8.6: 7.8.6` |

The advisory is a ReDoS in range parsing (`new Range()`, `validRange()`,
`satisfies()` and the like) with crafted ranges of more than about 16,000
characters. APIs that only parse or compare single versions are not affected.

semver 7.7.4 came only from app-builder-lib 26.18.0 and electron-updater 6.8.11,
which pin `~7.7.3`. Their latest stable releases (26.18.1 and 6.8.12, dist-tag
`v26`) still pin `~7.7.3`; only app-builder-lib 27.0.0-alpha.18 and
electron-updater 7.0.0-alpha.17 declare `~7.8.6` (`npm view`). A major alpha is
no option for the release build, so an override. semver 5.7.3 and 6.3.2 (the
patched releases of their lines) are untouched.

## Consumers

- electron-updater (runs in the packaged app): `out/AppUpdater.js` calls `parse`,
  `prerelease`, `gt`, `lt`, `eq`; `out/providers/GitHubProvider.js` calls `valid`,
  `prerelease`, `gt`, `lte`, `rcompare`. No range API, so the app was not exposed
  to the ReDoS; the alert is closed anyway.
- app-builder-lib (build only): `satisfies`, `validRange`, `coerce`, `clean`,
  `valid`, `gte`, `lt`, `prerelease`, on dependency ranges and Electron versions.

semver release notes 7.7.4 to 7.8.6: 7.8.0 adds `truncate`; 7.8.1 strips build
metadata before comparator trimming and fixes prerelease bounds in `subset`;
7.8.2 changes `inc` for dotted prerelease identifiers; 7.8.3 and 7.8.5 change
`includePrerelease` lower bounds of caret/tilde ranges; 7.8.4 rejects numeric
segments after x-ranges; 7.8.6 replaces the vulnerable regex with a scanner.
None touches the version functions electron-updater calls.

Behaviour, 7.7.4 against 7.8.6 (scripts, not committed):

- electron-updater's functions on 17 versions (release, prerelease, build
  metadata, `v`/`=` prefix, partial and invalid strings), every pair: 1,496
  cases, 0 differences.
- app-builder-lib's functions on every dependency, peer, optional, dev and
  `engines` range (1,999) and every version (315) in the installed
  `node_modules`: `validRange`, `coerce`, `clean`, `valid` per range,
  `satisfies` for every version × range, `gte`/`lt` on version pairs: 662,581
  cases, 0 differences.

## Codex findings

| #   | Finding                                                                                                                     | Verdict                                                                                                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | P2: `pnpm-workspace.yaml` and `CHANGELOG.md` point to this review, which did not exist yet.                                 | Confirmed; this file.                                                                                                                  |
| 2   | P2: the comparison covered only electron-updater's calls; app-builder-lib also uses `validRange`, `satisfies` and `coerce`. | Confirmed; the second comparison above covers them on the repository's real ranges, 0 differences. The packaged file list confirms it. |

Codex found the override syntax and range correct and semver 5/6 untouched.

## Gates

- `pnpm why -r semver`: 5.7.3, 6.3.2, 7.8.6; no 7.7.4. `pnpm audit`: no semver
  advisory left (remaining: tar, hono, parse5).
- `vitest run apps/desktop/src/main/updates.test.ts`: 12 passed (electron-updater
  is mocked there; the comparison above covers the real module).
- `pnpm lint`, `pnpm typecheck`: exit 0.
- `pnpm test`: exit 0, 118 files, 1881 passed, 4 skipped.
- `electron-builder --publish never --mac --dir` (not started, no signing
  identity) before and after the override: exit 0 both times; the app's
  `package.json` in `app.asar` is identical; the asar file list differs only by
  `node_modules/semver/functions/truncate.js` and
  `node_modules/semver/internal/trim-comparator-whitespace.js`; the bundled
  semver is 7.8.6 instead of 7.7.4. `--dir` writes no `app-update.yml`, so
  there was none to compare.
