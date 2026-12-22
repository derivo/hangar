# Review: plist override (2026-12-22)

Scope: open Dependabot alert 44 on `pnpm-lock.yaml`. Change: new override
`plist@<5.0.1: 5.0.1` in `pnpm-workspace.yaml` and the resulting
`pnpm-lock.yaml`. Follows
[2026-12-13-deps-security-2.md](2026-12-13-deps-security-2.md).

Reviewer: Codex (`codex exec -s read-only`).

## Alert and fix

| Alert     | Advisory            | Package, vulnerable range | Before | After | Fix                                |
| --------- | ------------------- | ------------------------- | ------ | ----- | ---------------------------------- |
| 44 (high) | GHSA-rwwr-mcmf-whxp | plist <5.0.1              | 3.1.0  | 5.0.1 | new override `plist@<5.0.1: 5.0.1` |

plist 3.1.0 came only from app-builder-lib 26.18.0 (pins `3.1.0`),
`@electron/osx-sign` 1.3.3 and `@electron/universal` 2.0.3 (both `^3`), all
build tools under electron-builder. No release of them declares plist 5, so
Dependabot's own update failed. 3.1.0 has no binary parser at all (`lib/` holds
only `parse.js` and `build.js`), but the advisory's range covers it.

plist 5 is ESM-only (`"type": "module"`), exports `parse`, `build`,
`parseBinary`, `parseOpenStep`, `buildBinary` and has no default export. Its
new dependency is `@xmldom/xmldom` 0.9.12.

## Consumers

All three load plist from CommonJS and get it through `require(esm)` (Node
22.12 or later, the repository's `engines`; CI runs Node 24):

- `app-builder-lib/out/util/plist.js` and `out/util/macosIconComposer.js`:
  `require("plist")`, then `parse`/`build`: the namespace has both.
- `@electron/osx-sign` (`dist/cjs`, it has no `exports` map): `__importStar`
  in `sign.js` and `util-entitlements.js` uses the named exports;
  `__importDefault` in `util-provisioning-profiles.js` wraps the namespace as
  `.default`, since it has neither `default` nor `__esModule`, so
  `plist_1.default.parse` works.
- `@electron/universal` (`dist/cjs/index.js`): `__importStar`, `parse`/`build`.

Behaviour, plist 3.1.0 against 5.0.1 (script, not committed): `parse` and
`build` give identical results for the shipped Hangar `Info.plist`, its helper's
and Electron Framework's `Info.plist` and `build/entitlements.mac.plist`; a
synthetic dict with string, real, integer, bool, date, data, empty array and
empty dict builds to the same XML. The one difference: `<data>` parses to a
`Uint8Array` instead of a `Buffer`. No consumer reads a data value; plist 5
builds the `Uint8Array` back to the same XML.

## Codex findings

None. Codex checked every consumer above, the `__importDefault` case and the
override syntax. It did not compare the XML parsers of 3.1.0 and 5.0.1; the
comparison above covers that.

## Gates

- `pnpm why -r plist`: one version, 5.0.1. `pnpm audit`: no plist advisory left.
- `pnpm lint`, `pnpm typecheck`: exit 0.
- `pnpm test`: exit 0, 118 files, 1881 passed, 4 skipped.
- `electron-builder --publish never --dir` on macOS (not started, no signing
  identity) before and after the override: exit 0 both times; the app's,
  `Hangar Helper`'s and `Hangar Helper (Renderer)`'s `Info.plist` are
  byte-identical; `plutil -lint` and `codesign -v` (ad-hoc signature) pass.
