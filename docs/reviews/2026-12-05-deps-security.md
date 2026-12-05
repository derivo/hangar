# Review: dependency security fixes (2026-12-05)

Scope: open Dependabot alerts 11–33 on `pnpm-lock.yaml`. Changes: overrides in
`pnpm-workspace.yaml` (cross-spawn, minimatch, tar), `ws` `^8.23.0` in
`apps/relay`, `apps/server` and `packages/relay`, and the resulting
`pnpm-lock.yaml`.

Reviewer: Codex (`codex exec -s read-only`).

## Alerts and fixes

| Alert         | Advisory            | Package, vulnerable range  | Pulled in by                                                                                | Fix                                                                    |
| ------------- | ------------------- | -------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 12 (critical) | GHSA-ghv9-86vm-4v8m | cross-spawn >=7.0.0 <7.1.0 | eslint, builder-util, @malept/cross-spawn-promise, @modelcontextprotocol/sdk (all `^7.0.x`) | override `cross-spawn@>=7.0.0 <7.1.0: 7.1.0`, in range                 |
| 14 (high)     | GHSA-37g9-w4hg-h9qr | ws >=8.0.0 <8.23.0         | our own `@hangar/relay`, `@hangar/relay-server`, `@hangar/server`                           | direct bump to `^8.23.0` (locks 8.23.1); Dependabot PR #62 is obsolete |
| 13 (medium)   | GHSA-c859-jr93-m5j4 | minimatch >=7.4.0 <=11.0.7 | typedoc, eslint, @typescript-eslint, @electron/universal, app-builder-lib                   | existing override raised to `minimatch@>=7.0.0 <11.0.8: 11.0.8`        |
| 23 (high)     | GHSA-ph3c-p786-j4rp | tar >=7.0.0 <7.5.24        | node-gyp 12.4.0 (`^7.5.4`), app-builder-lib 26.18.0 (`^7.5.7`)                              | override `tar@>=7.0.0 <7.5.24: 7.5.24`, in range                       |

## Remaining alerts

tar alerts 11, 15–22, 24–33 (17 high, 1 medium; 25 needs 8.0.2, the rest 8.0.0)
have no fix in the tar 7 line. They stay open:

- tar 8.0 is a new API: callbacks and Node.js streams are removed, `sync` is
  gone, entries are no longer streams (node-tar CHANGELOG, "8.0 – Breaking
  changes").
- node-gyp (`lib/install.js`, tarball download) pipes the response into
  `tar.extract({ strip, cwd, filter, onwarn })` as a Node stream inside
  `stream.pipeline`. That does not work with tar 8. node-gyp 12.4.0 declares
  `tar ^7.5.4`; the latest node-gyp 13.1.0 still declares `^7.5.7`, and
  `@electron/rebuild` 4.2.1 (latest) requires `node-gyp ^12.2.0`.
- app-builder-lib 26.18.0/26.18.1 and 27.0.0-alpha.16 declare `tar ^7.5.7`.
  Its call forms (`tar.extract({ file, cwd, strip })` in
  `out/util/electronGet.js`, `create(opts, [dir])` in `out/targets/archive.js`)
  look compatible with tar 8 (Codex finding 2), but forcing a major onto a
  `^7` consumer only for electron-builder would not close any alert while
  node-gyp still needs tar 7, so it was not done.
- Exposure: tar is only used at build time (electron-builder unpacks the
  Electron zip it downloads; node-gyp is not run, `npmRebuild: false`). The
  packaged app does not contain tar.

Revisit once node-gyp or electron-builder release a version that declares
tar 8.

## Codex findings

1. minimatch 11.0.8 is outside the declared ranges of six consumers
   (`^9.0.3`, `^10.2.2`, `^10.2.4`, `^10.2.5`). Valid, but not new: the 11.0.7
   override (2026-12-02-deps-minimatch.md) already did that. The advisory
   covers every release up to 11.0.7, including the 9.x and 10.x lines
   (latest 10.2.6), so there is no in-range fix. Accepted; lint (eslint),
   typecheck, tests and packaging (`@electron/universal`, app-builder-lib)
   pass with 11.0.8.
2. The tar 8 reason was too broad for electron-builder. Valid; the comment in
   `pnpm-workspace.yaml`, the CHANGELOG and this record now name node-gyp's
   stream use as the blocker and the declared ranges for both.
3. The review record was referenced but missing. Valid at review time; this
   file.

## Gates

- `pnpm install`: exit 0 (the "Ignored build scripts: electron-winstaller"
  warning exists on main too).
- `pnpm lint`: exit 0. `pnpm typecheck`: exit 0.
- `pnpm test`: exit 0, 117 files, 1807 passed, 2 skipped.
- `pnpm test:e2e`: exit 0, 80 passed, 2 skipped.
- `electron-builder --dir --publish never` (no signing identity, app not
  started): exit 0, `mac-arm64/Hangar.app` built with node-pty prebuilds.
  `require('node-pty')` loads under Node.
