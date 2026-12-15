# Review: dependency security fixes, round 2 (2026-12-13)

Scope: open Dependabot alerts 34–36 on `pnpm-lock.yaml`. Changes: overrides in
`pnpm-workspace.yaml` (cross-spawn, glob, minimatch), the pnpm patch
`patches/@electron__asar@3.4.1.patch` and the resulting `pnpm-lock.yaml`.
Follows [2026-12-05-deps-security.md](2026-12-05-deps-security.md).

Reviewer: Codex (`codex exec -s read-only`).

## Alerts and fixes

| Alert       | Advisory            | Package, vulnerable range   | Before | After   | Fix                                                              |
| ----------- | ------------------- | --------------------------- | ------ | ------- | ---------------------------------------------------------------- |
| 34 (high)   | GHSA-w3gc-668g-rf8f | cross-spawn >=7.0.0 <7.1.1  | 7.1.0  | 7.1.1   | override raised to `cross-spawn@>=7.0.0 <7.1.1: 7.1.1`, in range |
| 35 (medium) | GHSA-c6wh-w8c3-cv3g | glob <=14.0.5               | 7.2.3  | 14.0.6  | new override `glob@<14.0.6: 14.0.6` plus the asar patch below    |
| 36 (low)    | GHSA-3924-r96c-gp9w | minimatch >=11.0.6 <=11.0.9 | 11.0.8 | 11.0.10 | override raised to `minimatch@>=7.0.0 <11.0.10: 11.0.10`         |

`pnpm why -r` after the change: one version each of cross-spawn (7.1.1) and
glob (14.0.6); minimatch 3.1.5, 5.1.9 and 11.0.10, the first two outside the
advisory range.

## glob 7 to 14

glob 7.2.3 came only from `@electron/asar` 3.4.1 (pinned by app-builder-lib
26.18.0, also used by `@electron/universal` 2.0.3 and electron-winstaller) and
rimraf 2.6.3 (temp, electron-winstaller). No release of either declares glob
14, and the advisory has no fix below 14.0.6.

glob 9 dropped the callback API. With the override alone:

- `asar.createPackage` never settles: asar wraps `glob` with `promisify`, and
  the callback is never called. `scripts/check-proxy-addon.test.ts` builds its
  fixture with `createPackage` and failed 4 of 4 (timeouts); universal macOS
  builds would hang the same way.
- rimraf's async form throws `TypeError: glob is not a function`, but only for
  a path that is missing and contains glob characters (`rimraf.js` checks
  `hasMagic` and `lstat` first). Only Squirrel.Windows reaches it; we build
  nsis.

The patch changes asar's `lib/crawlfs.js` as asar 4.3.4 does: call `glob`
directly (it returns a promise) and pass `windowsPathsNoEscape: true`. It sorts
the result with glob 7's comparator (`localeCompare(b, 'en')`), so archive
order does not change. app-builder-lib packages with `createPackageFromStreams`
and `statFile`, which do not crawl.

Not done: `@electron/asar` 4 (ESM only, no default export, would change the
packaging path itself) and a rimraf patch (path not reached).

## Codex findings

1. P2: rimraf 2.6.3 still breaks with glob 14. Valid, known and accepted (see
   above); the comment, CHANGELOG and STATUS now name the exact condition.
2. P3: `.sort()` differs from glob 7's `localeCompare(b, 'en')`, which changes
   archive order (`apps` vs. `CHANGELOG.md`). Valid; the patch now uses glob 7's
   comparator.
3. P3: the review record was referenced but missing, and "moves
   `createPackage` to the promise API" was imprecise. Valid; this file, and the
   CHANGELOG now says "file crawl (used by `createPackage`)".

Codex found no vulnerable version left in the lockfile and no other consumer
broken among the 599 installed packages.

## Gates

- `pnpm lint`, `pnpm typecheck`: exit 0.
- `pnpm test`: exit 0, 118 files, 1859 passed, 4 skipped.
- `pnpm test:e2e`: 83 passed, 2 skipped, 1 failed: `agent-icon.spec.ts` timed
  out after 60 s in the full run (16.1 min); alone it passed 2 of 2. It polls
  `ps` every 5 s and uses none of the bumped packages.
- `pnpm package`: exit 0, `mac-arm64/Hangar.app`, dmg and zip built (not
  started); `app.asar` has 681 entries, node-pty prebuilds unpacked;
  `node scripts/check-proxy-addon.mjs` against it: exit 0 (mitmproxy 12.3.1).
