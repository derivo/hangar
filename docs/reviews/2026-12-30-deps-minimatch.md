# Review: minimatch override to 11.0.25 (2026-12-30)

Scope: open Dependabot alert 47 on `pnpm-lock.yaml`. Change: the override
`minimatch@>=7.0.0 <11.0.10: 11.0.10` in `pnpm-workspace.yaml` becomes
`minimatch@>=7.0.0 <11.0.25: 11.0.25`, and the resulting `pnpm-lock.yaml`.

Reviewer: Codex (`codex exec -s read-only`).

## Alert and fix

| Alert       | Advisory            | Package, vulnerable range   | Before  | After   | Fix                                                      |
| ----------- | ------------------- | --------------------------- | ------- | ------- | -------------------------------------------------------- |
| 47 (medium) | GHSA-p9q2-3w37-w9wr | minimatch >=11.0.0 <11.0.25 | 11.0.10 | 11.0.25 | override raised to `minimatch@>=7.0.0 <11.0.25: 11.0.25` |

The advisory: with default options `Minimatch.mergeRows()` recomputes its key
matrix for every merged column, so one crafted pattern of a few KB blocks the
event loop for seconds. It is a residue of GHSA-cf2h-pxjq-68xw.

minimatch is no direct dependency. 11.x reaches us through
`@electron/universal` 2.0.3 (`^9.0.3`), `@eslint/config-array` 0.23.5,
`@typescript-eslint/typescript-estree` 8.72.1, app-builder-lib 26.18.0, eslint
10.13.0 and typedoc 0.28.20 (all `^10.2.x`) and glob 14.0.6 (`^11.0.5`). The
override that lifts the `^9`/`^10` ranges to 11.x exists since the earlier
minimatch alerts; this change only raises its target to the first fixed release
(newest 11.x: 11.0.29). minimatch 3.1.5 and 5.1.9 stay: the advisory names only
11.x.

11.0.25 moves its own dependencies to `brace-expansion` 5.1.6 (was 5.0.12) and
`@isaacs/nonrecursive-glob-match` 1.1.14 (was 1.1.0). Engines of all three:
`20 || >=22`; Hangar requires Node >= 22.12.

## Exposure

None at runtime. Only build, lint and docs tools (eslint, typescript-eslint,
typedoc, electron-builder, glob) compile patterns, and only from our own
configuration, not from untrusted input.

## Codex findings

None. Codex confirmed the override covers every 11.x below 11.0.25 and leaves
3.x/5.x alone, the lockfile has one 11.x version with the stated transitive
versions, and the engines fit Node >= 22.12. It noted the forced major for the
`^9`/`^10` parents predates this change.

## Gates

- `pnpm why -r minimatch`: 3.1.5, 5.1.9, 11.0.25.
- `pnpm lint`, `pnpm typecheck`: exit 0.
- `pnpm test`: exit 0, 118 files, 1883 passed, 4 skipped.
