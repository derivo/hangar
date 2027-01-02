# Status

As of 2026-12-30, version 0.9.8. All milestones from
[specification-mvp.md](specification-mvp.md) §10 are implemented. Verification ran
locally on macOS (arm64). The gaps are listed below, the next steps in [roadmap.md](roadmap.md).

## Milestones

| No. | Milestone                                    | Evidence                                                                                                                |
| --- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1   | Repository, tooling, CI, CLAUDE.md, skills   | `pnpm lint`, `typecheck`, `test` green locally; `.github/workflows/ci.yml` green once (run 42001257976), **not stable** |
| 2   | Shell with sidebar, theme, test bay          | `apps/desktop/e2e/m2-shell.spec.ts`                                                                                     |
| 3   | Agent bay: project, session, worktree, shell | `apps/desktop/e2e/m3-agents.spec.ts`                                                                                    |
| 4   | Save and restore sessions                    | `apps/desktop/e2e/m4-restore.spec.ts`                                                                                   |
| 5   | Bus, permissions, MCP server                 | `bays/agents/src/main/mcp.integration.test.ts`                                                                          |
| 6   | CLI, MCP configuration, Claude Code hooks    | `bays/agents/src/main/cli.integration.test.ts` (real shell via node-pty), `e2e/m6-cli.spec.ts`                          |
| 7   | Status bar, notifications, badges, tray      | `apps/desktop/e2e/m7-notify.spec.ts`                                                                                    |
| 8   | Docs, skills, packages                       | macOS dmg/zip and Windows NSIS built; `e2e/m8-updates.spec.ts`; this file                                               |

## Results (local, macOS arm64)

| Command                                      | Result                                                                                                                                                                                               |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`, `lint`, `typecheck`, `build` | Exit 0                                                                                                                                                                                               |
| `pnpm test`                                  | 102 files, 1534 tests green, 2 skipped, random order; coverage 98.92 % / 97.28 % (gate incl. desktop main process, 2026-11-15, ADR 0045)                                                             |
| `pnpm test:e2e`                              | 67 green, 2 skipped, with error gate (2026-11-15, ADR 0045); `pnpm test:ssh` 3 of 3 (as of ADR 0025); `pnpm test:container` 6 of 6 (2026-11-15, `ps` check of ADR 0045)                              |
| E2E against package                          | 26 of 26 green against `release/0.1.0/mac-arm64/Hangar.app` (as of after phase 8); 2026-11-04 `secrets-board`, `local-server`, `sidebar-bays` 9 of 9 against a fresh package (`--mac dir`, unsigned) |
| Lint rule `packages/host`                    | Probe file with `import { app } from 'electron'` → `no-restricted-imports` error; `packages/host/src` 100 % lines, 98.11 % branches                                                                  |
| `pnpm docs:api`                              | typedoc without warnings; every public SDK interface is documented                                                                                                                                   |

**Icons:** The app icon source (`apps/desktop/build/icon.svg`) and rendered PNG
follow ADR 0026: dock-glow orange (`#ff8a2a`) on near-black (`#111214`), fine
lines and no grid, with the original silhouette, macOS tile shape and padding.
The phase 5 package `release/0.1.0/mac-arm64/Hangar.app` was checked with the
previous app icon (`icon.icns`); the updated icon still needs a package check.
The tray image remains a black template (phase 5 package check:
`isTemplateImage()` true, scales 1 and 2).
Silhouette against the tile 7.96:1. Contrast of the sidebar icons against
the dock (WCAG formula, axe does not check graphics): glyph 7.59:1 (light) and
11.22:1 (dark), agent bay 14.22:1 and 15.85:1.

The package (`electron-builder --mac dir --arm64`) thus covers all specs,
including grid, separate windows, permissions and jobs with the login shell of
the package. electron-builder signs locally with an existing Apple Development
identity; notarization is not done (see below).

**Accessibility:** axe-core 4.14.0, WCAG 2.2 AA, light and dark, 0 findings
for the app shell, settings, Hangar overview, agent bay (empty tree,
error message, ended shell, project overview, grid with three fields,
undocked session in its own window, permissions with session and
permanent permission including keyboard walkthrough, "Schedule job" form with
error message, job list after a run including keyboard walkthrough); agent bay and settings also in
English. 200 % zoom without overflow of the page, also with pseudo texts
(`e2e/a11y.spec.ts` and the specs above). Exception: At 200 % zoom the grid
scrolls within itself once its fields are down to 30 × 4 characters (ADR 0048;
two-dimensional content, WCAG 1.4.10).

Fresh clone (`git clone` + `pnpm install --frozen-lockfile`): all six
commands green. Electron 45 downloads its binary on first access, no
manual step is needed. pnpm reports ignored build scripts of
`electron-winstaller`; this only affects Squirrel targets, which Hangar does not use.

## Open points and limits

- **Signing and notarization**: configured (`electron-builder.yml`,
  `release.yml`), but not run. Prerequisites are an
  Apple Developer account and a Windows code signing certificate as secrets
  (list: skill `release`). Without a signature, auto-update does not work on
  macOS. The repository `derivo/hangar` is public (checked 2026-11-18), so
  `electron-updater` (`provider: github`) needs no token. Release 0.9.0 is
  published (2026-11-25, run 45643887645: arm64 dmg/zip, NSIS installer,
  AppImage, `latest*.yml`; no Intel macOS build). The first
  `release.yml` run (tag `v0.9.0`, run 45622289549) stopped at `pnpm test`
  because the workflow did not install mitmproxy; the tag was set again after
  each fix. No signing secrets exist, so the 0.9.0 packages are unsigned. The
  second run (45633628234) failed on macOS with `apps/desktop not a file`
  (a missing secret arrives as an empty `CSC_LINK`, which electron-builder
  resolves to the working directory) and on Windows with the flaky relay test
  "answers asking announces … at most once per interval" (also red in `ci.yml`
  on the same commit). Both fixed; empty signing variables are now unset. A
  manual run (`workflow_dispatch`) is a dry run that keeps the packages as
  workflow artifacts; dry run 45635936716 built dmg/zip, NSIS installer and
  AppImage. Unsigned macOS apps get an ad-hoc signature (`adhoc-sign.mjs`,
  checked by `codesign --verify` in the workflow); without it macOS calls the
  downloaded app "damaged". Release 0.9.1 is published (tag `v0.9.1`,
  run 45830741947: arm64 dmg/zip, NSIS installer, AppImage, unsigned like
  0.9.0). Release 0.9.2 is published (tag `v0.9.2`, run 46010312897, same
  packages, unsigned). Release 0.9.3 is published (tag `v0.9.3`, run
  46465214771, same packages, unsigned; the macOS job got a runner only on
  the third attempt). Release 0.9.4 is published (tag `v0.9.4`, run
  48296190048, same packages, unsigned). Release 0.9.5 is published (PR #80,
  merge 614a3b0, tag `v0.9.5`, run 49121949024, 10 assets, unsigned). Release
  0.9.6 is published (PR #90, merge 3569bc3, tag `v0.9.6`, run 49781418559,
  10 assets, unsigned). Release 0.9.7 is published (PR #99, merge d01e3d5,
  tag `v0.9.7`, run 52186969116, 10 assets, unsigned). Release 0.9.8 is the
  latest release: tag `v0.9.8` on the squash merge of its release pull
  request, built and published by `release.yml` (same packages, unsigned).
- **Security audit 2026-11-17** (source-only, `main` at 2c19132, no
  confirmed finding): of six leads that need validation, the main window's
  navigation guard (#29) and the bridge's Origin check and pairing limit
  (#30) are fixed, and so are (review
  `docs/reviews/2026-12-13-relay-server-hardening.md`): the relay's
  sign-in deadline (10 s) and cap (10 connections per address in no workspace), the
  loopback `Host` check of the server's `/health`, the member list version
  bounded by its issue time (ADR 0052) and the sender check of the `shell:*`
  IPC handlers. Documented as a known limit (ADR 0011, addendum 2026-12-15),
  no code change: a revoked member can renew its trust through a member it
  added when the relay withholds the revocation (the pair renews each other
  like any two honest members); later fix if workspaces include instances
  whose owners are not known directly: every instance confirms new members'
  fingerprints itself.
- **Dependency alerts** (2026-12-30): none open. `minimatch` 11.0.25 (alert 47) comes from the override in `pnpm-workspace.yaml`
  (`docs/reviews/2026-12-30-deps-minimatch.md`). `tar` 8.2.2 and `node-gyp`
  13.2.0 reach app-builder-lib 26.18.0 (tar `^7.5.7`) and `@electron/rebuild`
  4.2.1 (node-gyp `^12.2.0`) only through pnpm overrides
  (`docs/reviews/2026-12-30-deps-tar.md`,
  `docs/reviews/2026-12-30-deps-tar-8.2.md`); drop them once stable releases
  declare tar 8 and node-gyp 13. `semver` 7.8.6 reaches app-builder-lib 26.18.0 and
  electron-updater 6.8.11 (both pin `~7.7.3`) only through a pnpm override
  (alert 42, `docs/reviews/2026-12-27-deps-semver.md`); drop it once their
  stable releases declare `~7.8.6`.
  `plist` 5 (ESM-only) reaches electron-builder's CommonJS packages only
  through a pnpm override (`docs/reviews/2026-12-22-deps-plist.md`).
  `parse5` 8.1.1 (alert 45, auto-dismissed by Dependabot as dev-only) is
  fixed anyway (`docs/reviews/2026-12-27-deps-parse5.md`). `glob` 14
  runs under `@electron/asar` 3.4.1 only through a pnpm patch; rimraf 2.6.3
  (Squirrel.Windows only) still calls the removed callback API for missing
  paths with glob characters (`docs/reviews/2026-12-13-deps-security-2.md`).
- **CI**: First run on 2026-11-04 after the push to
  `git@github.com:derivo/hangar.git`. Since `96332a0` Windows, Linux (with the
  AppImage), SSH, both containers and all macOS E2E tests but one are green.
  Two E2E tests read the shell too early on the runner, never locally:
  `sidebar-order.spec.ts` (fixed in `96332a0`) and the local server pages in
  `a11y.spec.ts` (the host overwrote the pushed state; the test now pushes
  until it shows). Run 41932094202 then failed two other terminal waits that
  had passed before (`m4-restore.spec.ts:13`, `project-overview.spec.ts:15`).
  E2E tests now retry twice in CI (`playwright.config.ts`); a test that passes
  on retry is reported as flaky, so a rare real failure no longer turns the
  run red. Flaky tests are to be fixed one by one locally with
  `--repeat-each`. Run 42001257976 (`8b7feaf`) was the first with every job
  green, without a retry. Three red runs after it had these causes,
  all fixed since; Windows has been green in every CI run on `main` of
  2026-11-11 (`f06eeae`, `8c400c0`, `59f7475`):
  - Run 42062340811 (`8d1d0a7`, macOS, 2026-11-06): `local-server.spec.ts` ("the agent bay
    moves into the local server"): the terminal dropped live output until the
    scrollback arrived, but over the bridge an event can overtake that answer.
    Fixed with a position in `session.data` and `session.snapshot`
    (`bays/agents/CLAUDE.md`, `terminals.test.ts`).
  - Run 42005154571 (`a52e991`, Windows, 2026-11-06): `apps/relay/src/client.test.ts`
    (call timeout raised to 1000 ms while pairing) and
    `apps/relay/src/workspaces.test.ts` (`RelayClient` publishes its own
    changes one after another).
  - Run 43090058107 (`cfb5af1`, macOS, 2026-11-11): the same `local-server.spec.ts` test
    failed all three attempts; the poll for the shell's pid (`:123`) timed out.
    One cause: while the terminal replayed the scrollback after the restart,
    it dropped every input, so `echo AFTERQUIT=$$` lost characters. Since
    2026-11-12 it drops only xterm's answers then (`terminals.ts`); 5 of 5
    local runs with `--repeat-each=5` passed. `undock.spec.ts:13` needed a
    retry in the same run, cause not known.
  - Run 43207740369 (`985050a`, macOS, 2026-11-12): the same test failed all three
    attempts again, with the replay fix in place; the poll for the pid after
    `kill -9` timed out. A second run on the same commit and a rerun passed. So
    the replay was at most part of the cause; the rest is not known. Since
    2026-11-12 CI keeps the traces of failed attempts (artifact `e2e-results`).
  - Runs 43970975387 (`5343c87`, 2026-11-16) and 44192441915 (`main`, 2026-11-17):
    the same poll after `kill -9` failed all three attempts. The screenshots show
    `echo AFTERKILL=$$` followed directly by the next prompt, the output line gone,
    and characters missing at wrap points (pty and xterm differ in width). Probable
    cause: the resize after the reconnect makes the shell redraw its prompt over the
    output line. Since 2026-11-18 `shellPid` reads the pid from a file the shell
    writes, not from the screen; not yet confirmed by several CI runs.
  - `project-overview.spec.ts:15` passed only on retry in 5 of 23 macOS runs of
    2026-12-05: `echo x > x.txt && echo writ''ten` followed directly by the next
    prompt, `written` gone. A pty trace on CI (branch `diag/overview-flake`, run
    47634278366, 40 repeats) showed the shell printed `written` every time; a new
    pane sent 72 × 19, then 74 × 20, and the test failed exactly when 74 × 20 reached
    the shell after the command ran (5 of 5 failures, 35 of 35 passes before it):
    the readline prompt was drawn for 72 columns, xterm already had 74, and
    readline's redraw for the new size moved one line up over `written`. Cause of
    the first size: xterm's default 80 × 24 overflowed the field before the first
    fit, and the runner's room-taking scroll bars made the fit 2 columns and 1 row
    too small. Since 2026-12-06 `.terminal-host` clips its content
    (`bays/agents/src/ui/styles.css`); the same 40 repeats on CI (run 47635603215)
    passed 40 of 40 with only 74 × 20 sent. `grid.spec.ts` ("a new session sends
    its shell the size of its field only") checks it with macOS scroll bars set to
    "always".
  - `local-server.spec.ts:307` (workspaces move into the local server) failed 2 of 5
    local runs (2026-11-12): on quit `Host.stop()` closes the server connections
    before the bay views, and the feeds UI did not catch the "Not connected" of its
    first `state()` call. Since 2026-11-12 the feeds UI shows such errors
    (`App.tsx`); 10 of 10 local runs with `--repeat-each=10` passed.
  - `bays/agents/src/main/sessions.test.ts` "refuses new work once 100 tasks wait"
    failed once on Windows (PR #75, run 47840502020): it waited at most 1 s
    (`vi.waitFor` default) for `allocatePort`, which runs after a real `git worktree add`.
    Since 2026-12-13 the port promise exists before the call and the test does not wait;
    with a `git` slowed by 0.4 s 5 of 5 runs failed before, 0 of 5 after. Not reproduced
    on `windows-latest` (0 of 55 runs; git took 83–207 ms there), so a slow git spike or a
    git error is the likely, not a proven, cause. The test also
    fails now if the limit were below 100 (Codex). Review:
    `docs/reviews/2026-12-13-flaky-tests.md`.
  - `apps/server/src/connections.test.ts` "pairs with a server set up over ssh …" failed
    once under full-suite load with `Not connected`: its `until` returned silently after
    2 s while the reconnect over (fake) ssh took over 3 s. Since 2026-12-13 `until` fails
    instead (15 s bound); with `fake-ssh` slowed by 0.3 s 4 of 6 runs failed before, 0 of 6
    after. Under heavy load (about 4 × slower) the test still exceeds its 20 s timeout.
    `e2e/server.spec.ts:56` is not the same cause: 2 of 15 runs under CPU load timed out in
    `app.close()`. Not a hang (2026-12-28): the app's quit path finishes in under 0.1 s;
    after `quit` Electron waits for its starved helper processes (an empty app needs up to
    16 s, this test up to 30 s per close, and it runs the app twice). The test has 120 s
    since then; 0 of 24 failed under that load, before 1 of 48. The "Not connected" page
    errors at quit are gone: `Host.stop()` closes server bay views before the connections.
    Review: `docs/reviews/2026-12-28-server-spec-close-hang.md`.
  - `bays/proxy/src/main/engine.integration.test.ts` "reaches a public HTTPS host with the
    system roots" failed once on macOS (run 51043486105, attempt 1, `d0f46a4`, 2026-12-22):
    example.com answered the runner with Cloudflare's 403 "Attention Required" page, and the
    test expected 200. The test needs the public host: it proves mitmproxy verifies a real
    public chain against the bundle of system roots (ADR 0049, "Trust"), which a local
    server with a test CA cannot. Since 2026-12-27 it accepts any status example.com sends,
    as long as the flow has a `flow.response` with that status and no `flow.error`; a chain
    the roots lack still fails it (checked with an empty root set: mitmproxy's own 502, no
    `flow.response`). It still needs the internet.

  `release.yml` runs as a dry run (`workflow_dispatch`); publishing is untested.

- **Windows**: The installer was cross-built on macOS and never started.
  Unchecked are shell start (`defaultShell`), `hangar.cmd` and the app itself.
  Skipped under Windows: the integration tests with `/bin/sh`, the SSH tunnel
  with the fake ssh (shebang script), POSIX file modes, the local server
  (macOS only) and the POSIX job tests; two job tests run through cmd.exe. A
  job that times out or whose session closes ends its whole process tree under
  Windows too (`taskkill /T /F`, `job-process.test.ts`, Windows runner only). `writeDurable` flushes
  the file instead of the folder; whether that makes the rename durable on NTFS
  is not proven.
- **Linux**: Packages of the desktop app are only built in CI (node-pty has no
  Linux prebuilds and is compiled during install); the AppImage was never
  started. `app.setBadgeCount` only works in Unity-like desktops. The server
  on Linux is checked in containers: the shipped package (`pnpm
test:linux-server`) and its setup over SSH (`pnpm test:linux-setup`, ADR
  0041).
- **Auto-update**: Channel choice and options are tested. "Check for updates"
  in the settings (status, progress, "Restart and install", error message of
  electron-updater, on every platform) is tested with a fake updater
  (`updates.test.ts`, `Updates.test.tsx`) and with pushed states in
  `e2e/settings.spec.ts` (axe light and dark per state). A packaged 0.8.9
  test build on macOS downloaded 0.9.0 and then got Squirrel.Mac's error
  "Code signature at URL … did not pass validation" (2026-11-25). On macOS
  an updater error that names the code signature, once a version is known,
  now becomes the state `manual`: a message that the unsigned Hangar cannot
  install it plus a link "Download version X.Y.Z" to its release page (the
  shell window opens only `PROJECT_URL` and URLs under
  `https://github.com/derivo/hangar/releases/` without `%` that URL parsing
  leaves unchanged). Tested with the fake updater, `host.test.ts` (look-alike URLs)
  and pushed states in `e2e/settings.spec.ts` (axe light and dark, keyboard,
  long error text within its card); not yet observed with a real packaged
  build.
  While a newer version exists (`available`, `downloading`, `ready`,
  `manual`) the settings entry in the sidebar carries a badge (`↑`, or the
  inbox count when there is one) and the name "Einstellungen – Update
  verfügbar"/"Settings – update available"; tested in `Sidebar.test.tsx`
  (each state, start value, events, inbox combination, English) and
  `e2e/settings.spec.ts` (pushed `available`, then `current`; axe light and
  dark).
  The updates card and the badge keep a status event that arrives before the
  answer for the start status (`Updates.test.tsx`, `Sidebar.test.tsx`).
- **Real Claude Code run** (Claude Code 2.1.312, 2026-10-28, macOS,
  session with a cleaned environment in a temp repository):
  - `claude -p` in the session: server `hangar` connected, four tools
    (Claude Code rewrites `/` and `.` in the name to `_`, e.g.
    `mcp__hangar__dev_hangar_agents_session_setDescription`).
    `session.setDescription` and `session.setStatus` return `{"ok":true}`,
    the UI shows description and status; the stop hook sets "done".
  - Interactive `claude`: For every new worktree, Claude Code asks once
    "Is this a project you created or one you trust?". After that, `hangar` is connected without
    further approval (`/mcp`: 4 tools).
  - `claude mcp list` still shows `hangar` as "Pending approval"; `-p` and
    the interactive session connect nonetheless.
  - Not checked: the notification hook ("waiting for input").
  - If Hangar was started from a Claude Code session, the session shells inherited
    its `CLAUDE_*` and `ANTHROPIC_*` variables ("Transcript saving is
    off"). Fixed: `sessions.ts` filters `CLAUDECODE`, `CLAUDE_*`,
    `ANTHROPIC_*` and `MCP_*` from the inherited environment.
- **Status after an answer** (ADR 0053, Claude Code 2.1.347, 2026-12-15, interactive
  `claude` in tmux with logging hooks in a temp folder): `AskUserQuestion` and a
  permission prompt fire `PreToolUse`, `PermissionRequest` and the notification
  `permission_prompt`; the answer fires no `UserPromptSubmit`, but `PostToolUse`
  of the tool – for an approved command only when it has finished (20 s
  `sleep`: `PostToolUse` 20 s after the approval). A denial fires `Interrupt`
  with `reason: "permission_denied"` and no `Stop`. Covered by
  `agent-config.test.ts`, `functions.test.ts`, `cli.test.ts` and
  `cli.integration.test.ts` (the configured `PostToolUse` command turns
  `waiting` into `working` and leaves `done` alone). Not checked: the
  `Interrupt` hook through Hangar in a real session; parallel subagents whose
  tool ends while a prompt is still open set `working` too early.
- **`info/exclude`**: Git has no per-worktree exclude. The entries for
  `.mcp.json` and `.claude/settings.local.json` also apply in the main checkout
  (ADR 0008).
- **Specification §7, "once"**: For sensitive functions, the dialog offers
  "Always allow", "For this session" (for bays: "Only this time"),
  "Ask on every access" and "Deny". The interpretation is in ADR 0006.
- **Jobs** (ADR 0013): run only while Hangar runs; up to 15 seconds
  after the due time. The job of the agent bay runs as its own process in the
  worktree (ADR 0014), time limit 60 minutes; its output does not appear in the
  terminal. The call via `cmd.exe` and PowerShell is only backed by unit tests
  and has never run under Windows. A scheduled run (instead of "Run now")
  has only been checked with a faked clock in unit tests, not end to end.
- **Bundled bays**: `bays/agents` and `bays/browser` are listed in
  `electron-builder.yml`. New bays must be added there (skill `new-bay`).
- **Browser bay** (ADR 0015): Tabs of the person are permanent, each agent session has
  its own tabs and cookies; backed by `bays/browser/src/**/*.test.ts` and
  `e2e/browser.spec.ts` (local HTTP server: text, click, input, screenshot,
  separate cookies of two agents, restore, axe light/dark, 200 %).
  Also checked in the packaged app bundle. Functions without prompt
  (`openToAgents`), tabs close when their session ends (ADR 0016);
  both backed in `e2e/browser.spec.ts`. Page zoom (2026-11-07): keys,
  percent and reset in `browser-tabs.test.ts`, button in `App.test.tsx`,
  E2E `browser.spec.ts` (native key events, axe light and dark 0 findings).
  Page errors, find in page, open outside (ADR 0042, 2026-11-12): host events
  and request errors in `browser-tabs.test.ts`, `page.errors` in
  `bays/browser/src/main/index.test.ts`, error page, panel and find bar
  (edge cases per key and button) in `App.test.tsx`; E2E `browser.spec.ts`
  against a local server answering HTTP 500 with a console error, a 404 request
  and an uncaught exception (agent via MCP and the person's UI), native Cmd+F in
  the page, find counts, `shell.openExternal` stubbed, axe light and dark 0
  findings for panel, find bar and error page, 200 % zoom.
  Trusting a certificate (ADR 0043, 2026-11-13): `certificate-error` handling
  in `browser-tabs.test.ts`, UI channel without agent function in
  `bays/browser/src/main/index.test.ts`, button, hint and failure in
  `App.test.tsx`; E2E `browser.spec.ts` against a local HTTPS server with a
  self-signed certificate (openssl): `ERR_CERT_AUTHORITY_INVALID` for the agent
  tab and the person's tab, axe light and dark 0 findings, after the click page
  and its script load, and the agent tab in its own partition loads too.
- **Bays in the sidebar** (ADR 0017, 0050): a new Hangar starts with only the
  agent bay, plus with selection modal, removal via right-click, a switch per
  found bay in Settings → Bays (Space and Enter, settings stay open, follows the
  sidebar; `BaySwitches.test.tsx`, E2E `sidebar-bays.spec.ts` with axe light and
  dark); backed by `src/renderer/Sidebar.test.tsx` and
  `e2e/sidebar-bays.spec.ts` (keyboard, axe light/dark for the modal, restart,
  removal). The real native context menu is replaced in the test, not clicked.
  An error when starting a chosen bay appears in the modal; backed only by a
  unit test.
- **Shortcuts in the sidebar** (ADR 0027): Programs, folders, files and
  web pages via the plus ("Add to sidebar"), open by click, remove
  via right-click; backed by `packages/host/src/shortcuts.test.ts`,
  `src/renderer/Sidebar.test.tsx` and `e2e/shortcuts.spec.ts` (URL matrix, keyboard,
  axe light/dark, restart). File dialog, `shell.openPath`/`openExternal` and
  context menu are replaced in the E2E; the real opening is not checked automatically.
  Not run under Windows and Linux.
- **Multiple clicks on the same button** (ADR 0028): lock per action until the
  response, follow-up clicks of a multi-click ignored for creating, running,
  opening and deleting buttons, `Host.addBay` starts a bay only
  once. Backed by unit tests per button and `e2e/chaos.spec.ts` (4 tests,
  `click({ clickCount: 5 })`, 10 repetitions without failure). Submit buttons
  (add job, open, continue/pair) likewise. Every E2E test
  fails on an unhandled page error (`e2e/helpers.ts`). Server pairing
  and browser bay only per unit test under multiple clicks.
- **Main process of the desktop app** (`host.ts`, `browser-tabs.ts`, preloads):
  unit tests with Electron fake and real bay runtimes, in the coverage gate
  (`host.ts` 98.7 % / 94.1 %); `index.ts` only in the E2E. Real browser tabs in the E2E:
  load error, blocked redirect and links, popup, crash, 30 s limit
  (`e2e/browser.spec.ts`). The Electron fake only reproduces what the tests
  need; window, tray and dialog behavior of the real platform is only checked by
  the E2E.
- **`e2e/browser.spec.ts` was unstable** (fixed, derived from the code): The
  test read the file with token and MCP address as soon as it existed; but the shell
  creates it before writing. An empty content resulted in
  `fetch(undefined)` (`Failed to parse URL from undefined`). Now the test waits
  for the whole line. The failure was rare; 6 runs afterwards green are no
  proof, just no counter-evidence.
- **Grid E2E was unstable** (fixed): The agent bay measured the character size of the
  terminal only once at start. If that ran before the theme CSS was inserted
  (`dom-ready`), the fallback font applied (≈ 15 instead of 7.8 px per character) and the
  grid counted as full permanently. `Workspace.tsx` now measures again as soon as the
  measuring probe changes (`Workspace.test.tsx`).
- **E2E no longer disturbs** (2026-11-03): Under `HANGAR_E2E` the windows are
  invisible (`show: false`, opacity 0, clicks pass through), without focus and
  without dock icon; `HANGAR_E2E_SHOW=1` shows them. Probe: `isVisible` false,
  `isFocused` false, dock off. Limits: The tray icon still appears;
  native dialogs without a mock would appear (tests that trigger one replace
  it). Review: `docs/reviews/2026-11-03-e2e-hidden-windows.md`.
- **Server without UI** (ADR 0018): `apps/server/src/server.integration.test.ts`
  builds the server and starts it as a Node child process; a job of the test bay runs,
  the result is in `/health` and `jobs.json`, `SIGTERM` ends with exit 0.
  Permissions from rules or from the connected desktop (phase 11b), path check including symlink: `server.test.ts`,
  `options.test.ts`. Started by hand with the bays of the repository: agent bay
  (node-pty) loads under Node, browser bay is listed under `errors`.
- **Local server, step 1** (ADR 0036, on macOS): `e2e/local-server.spec.ts` loads a real LaunchAgent,
  the app pairs without a code, the server keeps answering after the
  app quits, the second start connects without a second entry. Copy per
  version, plist and cleanup: `local-server.test.ts`; `listen.json` and
  port before the bays: `server.test.ts`; `pair-code`: `bridge.test.ts`;
  `pairLocal`: `connections.test.ts`. Measured 2026-11-03: Electron 45 from
  a signed app copied via `ditto` runs as a LaunchAgent in
  Node mode, node-pty starts a shell, no dock entry
  (`lsappinfo`).
- **Local server, step 2** (ADR 0036):
  `e2e/local-server.spec.ts` creates a project in the agent bay of the app,
  starts with the local server (project moved, no own agent bay anymore,
  folder dialog), reads `echo $$` of the session and finds the same PID after
  quitting, after `SIGKILL` of the app and – with the packaged app – after replacing
  the bundle; an MCP call from the shell that keeps running sets the
  description; `ELECTRON_RUN_AS_NODE` is empty in the shell. Green with `out/`
  and with the packaged app. Move: `local-server.test.ts`; host:
  `host.test.ts`.
- **Local server, step 3** (ADR 0036):
  In the same E2E, the agent of the shell that keeps running opens
  `dev.hangar.browser/tab.open` via MCP; the browser bay of the app shows the tab
  "Agent Vom Server". Green with `out/` and on 2026-11-03 against the packaged app (`HANGAR_E2E_EXECUTABLE`, `e2e/local-server.spec.ts` and `e2e/a11y.spec.ts`). Protocol 3 (`offer`, `call`, `reply`, `sessionEnded`):
  `bridge.test.ts`, `client.test.ts`; only to the local server:
  `connections.test.ts`; registering, remembering across a restart and
  "Hangar is not open" via MCP: `server.test.ts`; caller
  `local-server` and subject `local-server:<bay-id>`: `bus.test.ts`; host,
  partition, dialog and move of the permissions: `host.test.ts`, browser bay
  `index.test.ts`, `prompter.test.ts`, `local-server.test.ts`. Without E2E: closing tabs
  at the session end of the server, the message when the app is closed.
  If a session ends without the app, the server reports it at the next offer
  (at most 500, in memory only; a restart of the server in between loses
  them): `bridge.test.ts`. A call in the permission dialog of the app no longer runs after a
  connection loss (`AbortSignal` up to `Bus.call`): `bus.test.ts`,
  `bridge.test.ts`, `host.test.ts`. Review:
  `docs/reviews/2026-11-03-local-server-step-3.md`.
- **Local server, step 4a** (ADR 0036):
  `e2e/local-server.spec.ts` stops the LaunchAgent with `launchctl bootout`;
  the sidebar shows "Agents (Local server is not running)", the page
  "Local server is not running", "Restart" brings the server back
  (`/health` 200) and "Agents" without suffix. Green with `out/` and on 2026-11-03 against the packaged app (`HANGAR_E2E_EXECUTABLE`, `e2e/local-server.spec.ts` and `e2e/a11y.spec.ts`). axe (WCAG 2.2 AA, light and dark) on
  "not running", "starting …" and "New version ready": `e2e/a11y.spec.ts`,
  0 findings; the states there are sent by the main process, not real.
  The hint "New version ready" with a real old runtime copy:
  `e2e/local-server.spec.ts`, fifth test, packaged only (copy under 0.0.1,
  hint, restart, copy gone). Without E2E: tray menu. Sidebar, page, hint:
  `Sidebar.test.tsx`, `App.test.tsx`; state, prompt, tray, log,
  notification without server name: `host.test.ts`; version and restart of the
  plist, a new build of the same version (copy `<version>+<build id>`, hint
  with both builds): `local-server.test.ts`, `host.test.ts`; "starting …" in the hint
  while restarting (`restarting`, also with the old server still connected):
  `host.test.ts`, `App.test.tsx`, axe in `e2e/a11y.spec.ts`; `sessions`: `bridge.test.ts`,
  `client.test.ts`, `server.test.ts`, `connections.test.ts`. At 200 % zoom
  the hint wraps; the shell reports its height (`shell:hintHeight`),
  the bay moves down below it: `App.test.tsx`, `host.test.ts`, `e2e/a11y.spec.ts`.
  Tray and prompt count running shells (`ctx.setRunning`, sum in the
  server): `sessions.test.ts`, `bay-runtime.test.ts`, `server.test.ts`. Review:
  `docs/reviews/2026-11-03-local-server-step-4a.md`.
  The page while it is down or restarting follows `server.log` (last 200 lines,
  `log-tail.ts`: missing file waited for, truncated file read from its start)
  (short reads, cut line starts dropped, endless lines capped at 64 KiB), can be paused
  and follows only while scrolled to its end (`App.test.tsx`), and names the reconnect
  attempt (`ServerView.retry`, counted before the change, gone once it gives up): `log-tail.test.ts`,
  `host.test.ts`, `App.test.tsx`, `connections.test.ts`; the real log and attempt
  after `launchctl bootout` in `e2e/local-server.spec.ts`, axe light/dark and
  200 % zoom of the log in `e2e/a11y.spec.ts`.
- **Local server, step 4b** (ADR 0036): Default in the packaged app
  on macOS, in the build from the repository only with `HANGAR_LOCAL_SERVER=1`
  or the switch; E2E start with `HANGAR_LOCAL_SERVER=0`. The third test
  in `e2e/local-server.spec.ts` runs without the variable: project in the app,
  switch on ("Takes effect after Hangar restarts."), restart (project in the
  server, service loaded), switch off (prompt), restart: project in the
  agent bay of the app, no service (`launchctl print`), no plist, no
  marker, `servers.json` empty. With the variable set, the switch is
  locked (`Settings.test.tsx`). Green with `out/` and on 2026-11-03 against the packaged app (`HANGAR_E2E_EXECUTABLE`, `e2e/local-server.spec.ts` and `e2e/a11y.spec.ts`); "Restart Hangar"
  (`app.relaunch`) without E2E. axe on the switch with hint, light and
  dark: `e2e/a11y.spec.ts`, 0 findings. Way back including winner on
  conflicts, rules of the agents from the server, abort in the middle of the way back
  (marker `returning`, bay where its folder is), failed stopping
  and step 1 service: `local-server.test.ts`; choice and variable: `localServerWanted`;
  `settings.json`: `settings.test.ts`; switch: `Settings.test.tsx`.
  Worktrees on the way back with real Git: `local-server.test.ts`. If
  stopping fails, the bay stays in the server (marker `migrated`), even without data
  there: `local-server.test.ts`. Review: `docs/reviews/2026-11-03-local-server-step-4b.md`.
- **Local server, step 5** (ADR 0036, point 11): Workspaces including
  identity in the server. `e2e/local-server.spec.ts`, fourth test: connect relay in
  the app, restart with `HANGAR_LOCAL_SERVER=1`; "Connected" with the
  same fingerprint, `<userData>/workspaces` gone, key in the server
  `plain:`. Move there and back, retroactively after step 4 with stop,
  unused folder without stop: `local-server.test.ts`; server with relay,
  without readable keys and for the paired desktop: `server.test.ts`; message
  `workspaces`: `bridge.test.ts`, `connections.test.ts`;
  `workspaceAction`: `apps/relay/src/workspaces.test.ts`; forwarding and
  page with stopped server: `host.test.ts`. Two instances over a real relay, one of them in the server: `server.test.ts` "answers an instance …" (Ben calls a shared function of a server bay, the desktop shares it). Without test: shared sessions of the agent bay between app and server. Review: `docs/reviews/2026-11-03-local-server-step-5.md`.
- **Whole E2E suite against the packaged app** (2026-11-03): 53 of 53 green
  (`HANGAR_E2E_EXECUTABLE`, app built with `electron-builder --dir` into a
  temporary folder, without signature). Without E2E remain "Restart Hangar"
  (`app.relaunch`) and the tray menu. Review of the gaps closed
  last: `docs/reviews/2026-11-03-local-server-gaps.md`.
- **Context menu of a session** (2026-11-04): `e2e/session-menu.spec.ts`:
  right-click opens at the pointer, moves up, color Blue sets
  `data-color`, Shift+F10 opens on the focused session, Esc returns
  focus, "Change description…" focuses the field, "Copy path"
  puts the path in the clipboard (`clipboard.readText`), "Schedule job…"
  focuses "Command", at the window edge the menu stays in the window, "Close
  session…" closes after confirmation. axe light and dark with open menu
  0 findings; 200 % zoom: menu in the window, last entry reachable
  (`e2e/a11y.spec.ts`). Unit: `Menu.test.tsx`, `ProjectTree.test.tsx`,
  `App.test.tsx`. Not checked: real context menu key under Windows and
  Linux (only as an event in the unit test). Review:
  `docs/reviews/2026-11-04-session-context-menu.md`.
- **Sort the sidebar** (ADR 0038, 2026-11-04): `e2e/sidebar-order.spec.ts`
  drags a bay, moves one via menu "Move up", drags a shortcut;
  `settings.json` and a restart keep the order; axe light and dark
  0 findings. With local server: board dragged in front of the bays of the app
  (`e2e/local-server.spec.ts`). Unit: `host.test.ts` (order, invalid
  inputs, menus), `Sidebar.test.tsx` (dragging, marking, lists separate).
  Not checked: context menu key by keyboard (native menu, E2E replaces it).
- **Board for workers** (ADR 0047 package 1, 2027-01-02):
  `bays/board/src/main/index.test.ts` (origin for every task, older board
  loads, revision, claim only from open, renew, finish once per claim id,
  release, rejection after edit, reopen, delete and for a foreign claim, lease
  runs out, default lease of 70 minutes for remote claims, an edit reopens a
  claimed task, `task.edit`, argument checks); `apps/relay/src/board.integration.test.ts`
  (an untrusted worker claims, renews and finishes without the inbox, a stale
  or foreign claim id is refused, `task.add`, `task.note`, `task.edit` queued;
  default lease, an edit reopens and cancels, a lease runs out); `bays/board/src/ui/App.test.tsx` (edit
  form matrix, Enter, Esc, double click, focus after the card moved); `e2e/secrets-board.spec.ts` (edit a
  claimed task with matrix: open again, the agent's renew then fails), `e2e/a11y.spec.ts`
  (edit form by keyboard, axe light and dark 0 findings, 200 % zoom),
  `e2e/chaos.spec.ts` (save five times); `host` `bay-runtime.test.ts` and
  `apps/server/src/server.test.ts` (`ctx.instance`). Not checked: the worker
  loop (later packages), the desktop wiring of `ctx.instance` without a local
  server (only in `index.ts`, no unit test). Review:
  `docs/reviews/2027-01-02-workers-board-api.md`.
- **Workspace inbox and activity log** (ADR 0046, 2026-11-16):
  `e2e/inbox.spec.ts`: two Hangars over a local relay; Ben's agent adds a
  task to Anna's shared board: queued, badge "Einstellungen, 1 Hinweis",
  board empty until Anna accepts (by keyboard); a rejected one never arrives;
  with trust the call runs at once and answers the task; the log shows all of
  it; axe light and dark 0 findings, 200 % zoom without horizontal scroll.
  `apps/relay/src/board.integration.test.ts`: queued, accepted with origin,
  trusted at once. Unit: `packages/bus/src/inbox.test.ts` (queue, accept,
  reject, leave, cap of 200, reservation, resume), `inbox-store.test.ts`,
  `activity-log.test.ts`, board and handover dedupe, `Workspaces.test.tsx`,
  `host.test.ts` (badge, notification). Not checked: notification on Windows
  and Linux; the server option to trust a member at join (comes with ADR 0047).
  Review: `docs/reviews/2026-11-16-workspace-inbox.md`.
- **Board across workspaces** (ADR 0037 addendum, 2026-11-04):
  `apps/relay/src/board.integration.test.ts`: Anna with a real agent bay and
  real board, Ben in the same workspace over a real relay; after
  sharing, Ben creates, claims and completes in the shared project, an unshared one
  is rejected, without sharing "Access denied". Unit:
  `bays/board/src/main/index.test.ts` (naming the project, foreign instance
  or session, hidden project by ID). Not checked: two real
  Hangar apps over a relay (E2E). Review:
  `docs/reviews/2026-11-04-board-workspaces.md`.
- **Password bay and board bay** (ADR 0021, 0037, 2026-11-04):
  `e2e/secrets-board.spec.ts`: create password (form matrix), reference
  `@secret:` in the project environment, the shell gets the value, in
  `state.json` and `vault.json` there is no plain text; once deleted, the shell does
  not start and says why. Board: person creates, an agent lists, claims,
  creates and completes via MCP; the only permission dialog is `secret.resolve`
  (`uses` without dialog, ADR 0032 addendum). axe light and dark 0 findings;
  multiple clicks: `e2e/chaos.spec.ts`. `bayOnly`: `bus.test.ts`,
  `packages/mcp/src/server.test.ts`, `apps/server/src/server.test.ts`, `manifest.test.ts`. With local server:
  `e2e/local-server.spec.ts` (password from the server shell, agent creates on the board,
  exactly one permission dialog, ADR 0036 addendum); packaged green (see table). Review:
  `docs/reviews/2026-11-04-password-and-board-bay.md`.
- **Feeds bay** (ADR 0040, 2026-11-09): `e2e/feeds.spec.ts` against a local
  RSS server: subscribe form (empty, `ftp://`, duplicate, happy path by Enter,
  exact error texts), entry in the history with link, a new entry after
  "Aktualisieren" appended last, a missing feed shows `HTTP 404` on the
  subscription, unsubscribe; settings dialog behind the gear: Tab reaches the
  gear, Enter opens, focus on the first field, Esc closes and returns focus,
  history 99 and interval 0 each show the exact error, Enter saves and the
  values stay; an agent reads `feed.items` and `feed.add` rejects
  `file://` via MCP (one permission dialog). axe light and dark 0 findings,
  also with the dialog open.
  With local server: `e2e/local-server.spec.ts` subscribes in the server's bay
  and sees the entry. Unit: `bays/feeds/src/main/index.test.ts` (100 % lines),
  `src/ui/parse.test.ts` (RSS 2.0, RSS 1.0, Atom, no feed), `src/ui/App.test.tsx`
  (dialog: focus, Esc, backdrop, one wrong field at a time, Enter, timer
  follows the interval). Not checked: real feeds from the web, the timer
  firing in the app (only start, "Aktualisieren" and new feeds), 200 % zoom by
  hand. Review:
  `docs/reviews/2026-11-09-feeds-bay.md`.
- **Proxy bay, engine** (ADR 0049, step 2, 2026-11-25): `bays/proxy/src/main/engine.integration.test.ts`
  against a real `mitmdump` 12.3.1 on macOS: 407 without, with a wrong and with the
  other listener's password; CONNECT with credentials; the upstream gets the
  original `Authorization` and never `Proxy-Authorization`; headers, query
  parameters (also encoded names) redacted, no secret in any event; only
  `127.0.0.1` listens (`lsof`); a pass-through host gives a `tunnel` row with the
  client's byte counts (up to the TLS close alerts); a WebSocket gets no
  compression, also when the server claims it unasked, and a 20 MB message ends
  with 1009 and `ws.tooLarge`; a gzip body reaches the bay compressed; `unlisten`
  closes the tunnel and WebSocket of that listener only; `example.com` through
  the proxy with the system roots (any upstream status counts) (macOS: `cert.pem`, keychain and Node's bundled
  roots, without roots the keychain trust settings deny; checked with fixtures
  of the export format, a real denied root not tried). Unit: `protocol.test.ts`, `ca.test.ts`,
  `engine.test.ts` (fake process: backoff, restore order, races), `index.test.ts`.
  E2E: `e2e/proxy.spec.ts` (status line, axe light and dark 0 findings). Not
  checked: Linux and Windows locally (CI), HTTP/2 uploads, the addon's stdout
  limits, the copy of the addon in the packaged app (CI step
  `scripts/check-proxy-addon.mjs` loads it from `app.asar`). Review:
  `docs/reviews/2026-11-25-proxy-engine.md`.
- **Proxy bay, sessions through the proxy** (ADR 0049, step 3, 2026-11-30):
  `e2e/proxy.spec.ts` with a real `mitmdump` 12.3.1 on macOS: "Verkehr beobachten"
  switched on in the project overview by keyboard, a new session's `curl` reaches
  a `127.0.0.1` test server whose CA only mitmproxy trusts, over the proxy's port
  (`%{remote_port}`), the server sees no `Proxy-Authorization`; a request to
  `$HANGAR_MCP_URL` goes to its own port; the context menu entry switches off by
  keyboard and then says "gilt ab dem nächsten Start"; axe light and dark 0
  findings on the overview and the open menu. Server test `watched sessions
after a cold start`: a stored watched session restores with proxy variables
  (fake engine and terminal). Unit: proxy bay `index.test.ts` ("proxy.env":
  bind before answer, same port again, new bundle path with other certificates
  and the old file unchanged, Windows `gitConfig`, unbind, 60 s before reuse,
  origin keys, callers, `proxy.status` as `{ engine, version?, reason? }`), `sessions.test.ts`; agent bay
  `sessions.test.ts` ("watching traffic": override of inherited `https_proxy` and
  `no_proxy=*`, no call when unwatched, failure blocks the start, last answer
  counts, `GIT_CONFIG_*` appended also on a restart, switched off it starts;
  "input while the shell starts": keys typed during `proxy.env` or
  `secret.resolve` arrive in order once the shell first prints or after
  `HELD_INPUT_MS`, dropped on a failed or superseded start or a shell ending
  before it printed, at most `PENDING_INPUT_LIMIT` characters),
  `functions.test.ts` (`session.info` fields), UI tests of `ProjectPane`,
  `ProjectTree`, `App`. Flows under project and session and `flow.list`: see
  step 4 below. Not checked: Windows and Linux locally (CI), both agents
  through the proxy from a session, 200 % zoom by hand. Review:
  `docs/reviews/2026-11-30-proxy-sessions.md`.
- **Proxy bay, flow store** (ADR 0049, step 4, 2026-12-01): `e2e/proxy.spec.ts`
  with a real `mitmdump` 12.3.1 on macOS: after the watched session's `curl`, the
  proxy bay's `state` lists project "shop" with that session and one request,
  `flows` returns the flow with status 200; `flow.list` over MCP with the
  session's token returns it, a second session's token gets an empty list and
  `Unknown flow` for its id. Unit: `store.test.ts` (rule parsing: an invalid rule
  skipped and named, the defaults when empty or none is valid; first-match classification, eviction by count and by bytes,
  filters, batching every 250 ms, pause with marker row, clear, SSE events, text
  and binary WebSocket messages, `truncated` per direction, 100 000 characters per
  direction, repeated header names, utf8/base64), `index.test.ts` "flows" (own
  session only, origin keys, `No session`, `since`/`limit`/`more`, same redacted
  detail as the UI, `state` in `project.list` order, UI filters, clear, pause,
  settings) and a bus test that "For this session" does not reach a second
  session. Not checked: Windows and Linux locally (CI), both agents through the
  proxy, memory use with 5 000 real flows. Review:
  `docs/reviews/2026-12-01-proxy-flow-store.md`.
- **Proxy bay, UI** (ADR 0049, step 5, 2026-12-02): `e2e/proxy-ui.spec.ts` with a
  fake `mitmdump` and the real agent bay (two watched sessions in "shop", one in
  "blog"): project and session filter, class chip and text filter, collapse kept
  across a reload, ↑/↓ keep focus on the same row elements and Enter focuses the
  detail, WAI-ARIA tabs (arrows, Home/End, panel labelled by the tab), JSON
  pretty-printed, redacted header marked, a live SSE row updating until done, pause
  with nothing stored and the pause row on resume, clear of one session; Tab order
  walked (one stop for the rows, one for the tabs), axe-core light and dark 0
  findings, 200 % zoom (one column, no horizontal scroll, controls reachable, axe
  0 findings); 5 000 rows virtual (under 200 rows in the DOM), scrolled top to
  bottom in 2 s with `requestAnimationFrame`; asserted is the row count in the DOM,
  frame times (p95 9.1–18.9 ms locally), long tasks and Total Blocking Time are only
  logged and attached (no budget separated a broken list on CI,
  `docs/reviews/2026-12-05-proxy-scroll-blocking-time.md`). Unit: `App.test.tsx` (filters, collapse, keyboard, tabs,
  untrusted content as text, curl, live rows, pause, clear, empty states),
  `format.test.ts`, `index.test.ts` (`state.missing`, `maxFlows`). Not checked:
  a screen reader by hand, real agent traffic in the view, Windows and Linux (E2E
  runs on macOS only). Review: `docs/reviews/2026-12-02-proxy-ui.md`.
- **Proxy bay, export, pass-through, CA renewal** (ADR 0049, step 6, 2026-12-03):
  `e2e/proxy-ca.spec.ts` with a real `mitmdump` 12.3.1 on macOS: a watched session's
  `curl` with an `Authorization` header goes through; "Als HAR exportieren" by keyboard
  (Escape returns the focus, Tab order radio, Cancel, Save) saves a HAR 1.2 file with
  that request and without the token; "CA erneuern" with confirmation: the running shell
  is named "neu starten, um der neuen CA zu vertrauen" and its `curl` fails TLS (exit
  60), after "Shell neu starten" it works and the name is gone; a `curl --cacert` that
  trusts only the server's CA fails at mitmproxy's certificate, "Host durchreichen:
  127.0.0.1:<port>" on its failed row lists the host, and the next `curl` gets the
  server's own certificate and a tunnel row. axe-core light and dark 0 findings on the
  export dialog, the renewal dialog, the named session, the pass-through action and the
  list; 200 % zoom (buttons reachable, no horizontal scroll). Unit: `index.test.ts`
  (HAR shape, redaction as stored, base64, SSE, WebSocket, CONNECT rows; pattern
  escaped and anchored, also with Python's `re.search` as mitmproxy: `pinned.invalid:8443`
  matches, `xpinned.invalid:8443` and `pinned.invalid:443` do not; list kept across a
  restart; invalid host or port refused; renewal: `proxy.env` waits during the swap,
  new generation path, old bundle unchanged, `staleCa` until the next answer, stopped
  engine not started), `App.test.tsx`. Direct connections of `codex exec` during an
  outage and with an untrusted CA: ADR 0049, threat model (observed outside Hangar with
  the same variables). Manual checks: see step 7 below.
- **Proxy bay, hardening plan A** (roadmap step 8, findings #2, #3, #5, #6, #9, #16, #17,
  2026-12-09): one test per finding that failed before the fix, in
  `engine.integration.test.ts` ("addon hardening with a real mitmdump", mitmdump 12.3.1)
  and `protocol.test.ts`. Plans B, C and D done. Review:
  `docs/reviews/2026-12-09-proxy-addon-hardening.md`.
- **Proxy bay, step 8 plan B – store and HAR** (findings 8 and 10, 2026-12-13):
  `store.test.ts` "8: many small chunks of an unfinished SSE event do not keep one entry
  each" and `har.test.ts` ("10: …": `gzip`, `deflate` with and without zlib header, `br`
  decoded; cut, broken, too big, unknown and chained encodings kept as sent with a comment;
  64 MB decode budget per export). Request bodies are still exported as sent. Review:
  `docs/reviews/2026-12-13-proxy-store-har.md`.
- **Proxy bay, documentation and final review** (ADR 0049 accepted, step 7, 2026-12-06):
  Codex review of the whole feature plus a security pass,
  `docs/reviews/2026-12-06-proxy-final-review.md`: 18 findings, 6 fixed test-first (tests
  named "review 2026-12-06" in `index.test.ts`, `App.test.tsx`, `ca.test.ts` and the agent
  bay's `sessions.test.ts`; the timing-safe password check through
  `engine.integration.test.ts`), 12 handed to roadmap step 8 "Hardening" (plans A addon, D
  Windows, B store and HAR, C lifecycle; four of them security-relevant). Steps 1–8 are
  done (step 8: #77, #76, #78, #79, released in 0.9.5). Open follow-ups: A2 (a buffered
  body cut off midway counts 0 bytes, mitmproxy limit), HAR `charset` not transcoded to
  UTF-8. A3 done (2026-12-15): `tls.failed` and `tunnel` keep mitmproxy's text without hex
  runs or bytes literals, at most 200 characters (`engine.integration.test.ts`, "never
  forwards the bytes of a broken ClientHello in tls.failed (A3)", real mitmdump 12.3.1;
  `docs/reviews/2026-12-15-proxy-error-hex.md`). The `tunnel` path has its own test since
  2026-12-28 ("never forwards byte dumps or long text in the error of a tunnel row (A3)": a
  real `tcp_error` under `connection_strategy=lazy`, its text lengthened by a test addon, as
  mitmproxy 12.3.1 gives tunnel rows an error only in that mode;
  `docs/reviews/2026-12-28-proxy-tunnel-test.md`). HAR: two exports from E2E runs on macOS (real mitmdump 12.3.1
  and the fake engine, 1 and 10 entries) valid against the HAR 1.2 schema (`har-validator`
  5.1.5) and own checks; `httpVersion` is empty. axe-core light and dark 0 violations on
  every proxy view (the specs plus a temporary scan of the install hint, the paused view and
  every detail tab of seven kinds of rows). Windows and Linux CI run the proxy bay's unit
  and engine integration tests (real mitmdump) and the packaged addon check, but no proxy
  E2E spec (E2E runs on macOS only). **Manual, not done:** importing a HAR into a browser's
  network panel (Chrome DevTools: Network → Import HAR); a VoiceOver pass; the E2E specs on
  Windows and Linux.
- **Proxy bay, step 8 plan D – Windows** (findings 1 and 15, 2026-12-09): `format.test.ts`
  "quotes curl for cmd.exe on Windows (review finding 1)" and `App.test.tsx` (label and
  copy on `Win32`) on every OS; on the Windows CI job "passes the curl arguments through a
  real cmd.exe unchanged" (`&`, `%PATH%`, `|<>()!^`, quotes and backslashes reach the program
  as one argument each, nothing else runs) and `ca.test.ts` "leaves the CA key readable by the
  user alone …" (folder everyone may read, then only the user's SID in the DACL of the folder,
  an older and a new key file). **Not done:** PowerShell quoting (the label names cmd.exe);
  the DACL of a real installation. Review: `docs/reviews/2026-12-09-proxy-windows-hardening.md`.
- **Proxy bay, step 8 plan C – lifecycle** (finding 13, 2026-12-13): `index.test.ts`, three
  tests named "finding 13": `deactivate` stops the engine only after a running CA renewal or
  settings restart, a cached `proxy.env` waiting for the renewal fails with "Proxy bay
  stopped", and neither a renewal nor a settings change after `deactivate` restarts the
  engine. Review: `docs/reviews/2026-12-13-proxy-lifecycle.md`.
- **Server in operation, phase 12** (ADR 0029): `pnpm test:container` builds the
  production image and checks with Docker Desktop (Linux arm64): runs as uid
  1000, `/data` with mode 700, health check `healthy`, agent bay loaded, no
  answer on the container IP; pairing via `docker exec`
  (`docker/server/docker-ssh.mjs`), session prints `before-42 key-smoke-key`
  (API key from `docker run -e`), a job checks the key and ends
  successfully; after `docker restart` the session (scrollback with "Hangar
  restarted", new shell answers) and the result of the job are there again. Without the
  fix in `sessions.ts` (filter only on `CLAUDECODE`) the test fails
  (mutation probe). In CI as job `container` (Ubuntu), not run yet (no
  push). Compose example checked with `docker compose config`, systemd unit with
  `systemd-analyze verify` (Debian bookworm, exit 0); both not as a
  running service. Backup and restore from `docs/server-operations.md`
  played through on throwaway volumes (archive 600, permissions and content back).
  Linux checked only in the container, `network_mode: host` not (macOS).
  Review: `docs/reviews/2026-11-01-server-operations.md`.
- **Server on Linux machines, step 1** (ADR 0041): `pnpm package:linux-server`
  builds both packages with Docker (arm64 natively on macOS arm64, x64 under
  emulation): 45.8 MB and 46.1 MB, `requirements.json` glibc 2.34,
  `GLIBCXX_3.4.22`, `CXXABI_1.3.11`. `pnpm test:linux-server` 4 of 4 for arm64
  (node-pty spawns a shell on Rocky Linux 9 with glibc 2.34, fails on Debian 11
  with 2.31) against `debian:bookworm-slim`
  without Node (bays agents, board, feeds without errors; session reaches the
  `hangar` CLI, status turns `waiting`; after `docker restart` scrollback and
  new shell). x64 only in the CI job `linux-server` (under emulation locally
  the image build exceeds the hook timeout). `electron-builder --dir`: both
  packages in `Resources/linux-server`; without `dist/linux-server` it warns
  "file source doesn't exist" and packages anyway.
  Review: `docs/reviews/2026-11-11-linux-server-package.md`.
- **Server on Linux machines, step 2** (ADR 0041): setup over SSH
  (`packages/bridge/src/setup.ts`, checkbox in "Connect to server").
  `pnpm test:linux-setup` 3 of 3 locally (Docker Desktop, arm64) against
  `docker/linux-machine` (Debian bookworm, sshd, systemd as PID 1): the
  refusals for an old glibc and a missing package before any upload (the
  other refusals only in `setup.test.ts` with prepared probe output), setup with real ssh (modes 700/600, unit enabled,
  `PATH` from the login shell in `server.env`), pairing, a session whose
  `hangar status waiting` arrives; setting up again uploads nothing, keeps the
  server id and reads the new port. x64 only in the CI job `linux-server`.
  E2E `e2e/server.spec.ts` (macOS): the probe runs for real over
  `fake-ssh.mjs` and is refused ("not Linux (Darwin)"); the done state with
  the lingering hint comes from a stubbed IPC answer; axe 0 violations in
  form, refusal and done state, light and dark. Not checked: a real remote
  machine, lingering switched on, a machine without `loginctl`. Updates of an
  installed server come in step 3.
  Review: `docs/reviews/2026-11-11-linux-server-setup.md`.
- **Server on Linux machines, steps 3 and 4** (ADR 0041): build comparison
  over SSH at app start (`serverUpdate`), hint in the server's name and above
  its bays, "Restart server …" and "Remove server …" in its menu, cleanup of
  older runtimes after a successful start, uninstall with or without the data
  folder. `pnpm test:linux-setup` 5 of 5 locally (arm64): an older runtime is
  gone after the restart, `serverUpdate` reads the unit's build (none for the
  same package, the running one against a newer), uninstall stops the server
  and removes unit and runtimes, keeps `data/` and removes it when asked.
  Host and UI in unit tests (`host.test.ts`, `App.test.tsx`,
  `Sidebar.test.tsx`). Changed from the ADR: no live log during the restart,
  the last lines of `server.log` in the error message instead. Not checked:
  a real update between two app versions, a machine that is unreachable at
  app start (no hint until the next start).
  Review: `docs/reviews/2026-11-11-linux-server-update.md`.
- **Remote callers in the bus, phase 13** (ADR 0011): `Caller` `remote`, check
  of `remote: true`, "not sensitive", membership and share list before
  every stored permission and again after the dialog; permissions on the subject
  `remote:<fingerprint>/<bay-id>`. Unit: `bus.test.ts`, `manifest.test.ts`,
  `prompter.test.ts`, `client.test.ts`. Membership and share list come
  from the `RelayClient` since phase 15/16; calls over a real relay are backed by
  `relay.integration.test.ts`, `handover.integration.test.ts` and
  `board.integration.test.ts` (all `apps/relay`). Review:
  `docs/reviews/2026-11-01-phase-13-bus-remote.md`.
- **Cryptography between instances, phase 14** (ADR 0011): `packages/relay` tested with
  two instances in the same process (`relay.test.ts`): end to end in
  both directions, wrong signature, modified ciphertext and modified
  header, non-member, replay also after restart of the receiver, expired
  list and self-renewing revoked members are rejected.
  Mutation probes against eight checks. `fsync` before execution is in the code,
  but not checked with a real power failure. Still without network and without storage of the
  keys. Review: `docs/reviews/2026-11-01-phase-14-relay-crypto.md`.
- **Relay server, phase 15** (ADR 0011): `apps/relay` and `RelayClient`.
  `relay.integration.test.ts`: two buses over a local relay, shared
  function works, an unshared one is neither announced nor callable,
  plain text marker neither in the log nor in `relay.json`. Container smoke test
  (`docker/relay/smoke.check.ts`): without root, `healthy`, TLS with own
  certificate, workspace survives `docker restart`. Checked only on macOS with Docker
  Desktop; the CI job `container` runs it too, but has never
  run (nothing pushed). UI: phase 16. Review:
  `docs/reviews/2026-11-02-phase-15-relay-server.md`.
- **Workspaces UI, phase 16** (ADR 0030): Settings "Workspaces"
  (relay, create, invite, join, admit only by the inviter,
  shares) and shared projects of the agent bay. `e2e/workspaces.spec.ts`: two
  instances over a local relay, joining with fingerprint, shared session
  including description and status change at the other one, end of the share; axe
  light/dark (settings, agent bay), keyboard when creating, 200 % zoom without
  horizontal overflow. Renewing the lists, retries and overlapping
  connections are only backed by `apps/relay/src/workspaces.test.ts`. macOS only;
  Linux without keychain (`plain:`) and CI not checked. Review:
  `docs/reviews/2026-11-02-phase-16-workspaces-ui.md`.
- **Handovers, phase 17** (ADR 0031): `handover.create` opens a new session in its
  own worktree, `handover.get` and `hangar handover` read it. E2E
  `e2e/handover.spec.ts`: handover from a session, display above the terminal,
  `hangar handover` in the new session, axe light/dark, 200 % zoom. Remote:
  `apps/relay/src/handover.integration.test.ts` with a real agent bay over a
  local relay, rejected without share. A remote handover between two
  desktop instances is not checked end to end. Review:
  `docs/reviews/2026-11-02-phase-17-handovers.md`.
- **Manifest permissions, phase 18** (ADR 0032): `uses`, `agentSessions`,
  `dataVersion` in the schema; `ctx.call` only to the own bay and to `uses`,
  `registerAgentSession` only with `agentSessions: true`. Backed by
  `packages/host/src/bay-runtime.test.ts` and `packages/sdk/src/manifest.test.ts`;
  the agent bay runs in the E2E suite with the new manifest. `dataVersion` has
  no effect yet (backup follows with updates). Review:
  `docs/reviews/2026-11-02-phase-18-manifest-permissions.md`.
- **`.bay` packages and index, phase 19** (ADR 0033): `pnpm pack:bay` run with Node
  against the built agent bay, system `tar` reads the package. Rejected
  in `packages/host/src/bay-package.test.ts` and `bay-index.test.ts`: wrong
  signature, wrong checksum, `../`, absolute and Windows paths, links, devices,
  duplicate paths, negative sizes, too deep paths and too many entries,
  damaged or truncated archive; when packing, paths outside the bay,
  links on the way and unsafe ID or version; expired and
  rolled-back index. Still without installation (phase 20). Review:
  `docs/reviews/2026-11-02-phase-19-bay-packages.md`.
- **Installation, update, rollback, phase 20** (ADR 0034): E2E
  `e2e/bay-install.spec.ts` with a local, signed index: installation by
  keyboard, in the sidebar after restart, update with permission diff in the dialog,
  rollback, axe light/dark in the settings, 200 % zoom without horizontal
  overflow. Data backup on a new `dataVersion`, restoring on
  rollback and resetting newly sensitive permissions are only backed by
  `packages/host/src/bay-store.test.ts`. No built-in key,
  no published index (phase 21: the GitHub remote exists since 2026-11-04; the
  repository is public now, but where index and packages are published is
  undecided; parked 2026-12-28: bays ship with the app, no separate bay
  updates for now). Review:
  `docs/reviews/2026-11-02-phase-20-installation.md`.
- **Bridge desktop ↔ server, part 10a** (ADR 0019): Pairing with code,
  token, fingerprint, protocol version and error paths backed by
  `apps/server/src/bridge.test.ts` (real server, client from `@hangar/bridge`).
  Unchecked: the branch "signature invalid" (would need a forged server).
- **Bridge, part 10b** (ADR 0019): `apps/desktop/e2e/server.spec.ts` starts
  `hangar-server` as a child process, pairs via the dialog (Enter), creates project
  and session on the server, types in the terminal (output and worktree in the
  data folder of the server), disconnects and connects via the menu and after
  a restart of the desktop app finds server, bay and terminal again; axe light/dark
  for pairing and sidebar without findings. `ServerConnections`:
  `apps/server/src/connections.test.ts`.
- **Path form, part 11a**: On a server, the agent bay asks for a path instead of the
  folder dialog (`window.hangar.server`). `e2e/server.spec.ts`
  against the real server, one wrong value each: empty → "Enter a path", outside
  `--root` → "Folder outside the allowed roots (--root): …", by Enter a missing folder →
  "Folder not found: …"; field keeps the value and is `aria-invalid`; last
  the valid path. axe light/dark with error message without findings. In addition
  `bays/agents/src/ui/App.test.tsx` (focus, Escape, Cancel, Enter). Open: The
  messages of the server come in its language, not in that of the desktop.
- **Permission dialog over the bridge, part 11b** (ADR 0019): `e2e/server.spec.ts` –
  an agent in the session on the server calls the sensitive function of the
  vault bay via `curl`; the dialog on the desktop reads "On the server "Testserver":
  An agent in a session of "dev.hangar.agents" wants to call
  "dev.hangar.vault/secret.read".", "Deny" → in the terminal `denied`,
  in `permissions.json` of the server `deny`. Without desktop, after time limit or
  disconnect the bus stores nothing (`server.test.ts`, `bridge.test.ts`); only the
  desktop that was asked answers, only with a matching choice; a server that floods
  questions gets at most 10 open ones (`client.test.ts`).
- **Checking notifications in the settings** (ADR 0044, 2026-11-13): refusal
  kept from `failed`, test notification (`shown`, `failed`, `unknown` after
  10 s, `unsupported`) and the settings page per platform in `host.test.ts`;
  section with every answer, Linux without a settings page and the double click
  in `Notifications.test.tsx`; E2E `m7-notify.spec.ts`: keyboard (focus, Enter),
  recorded test notification, `shell.openExternal` stubbed with the macOS page,
  axe light and dark 0 findings, 200 % zoom. Not checked: real delivery by
  macOS, Windows or Linux (the E2E records instead of showing), Windows and
  Linux at all (no machine); on the person's Mac `dev.hangar.app` had no entry
  under Notifications, cause not yet confirmed.
- **Agent logo in the session entry** (ADR 0045, 2026-11-15): the project
  tree shows the logo of Claude Code, Codex or OpenCode running in a session's
  shell, found with `ps` every 5 seconds (not on Windows). `e2e/agent-icon.spec.ts`
  runs a program called `claude` in a session: logo at the right, axe light and
  dark 0, 200 % zoom without overflow, gone after Ctrl+C. Codex review in
  `docs/reviews/2026-11-15-session-agent-logo.md`.
- **Notifications, badges and jobs of the server, part 11c/11d** (ADR 0019):
  `e2e/server.spec.ts` – a job (`hangar status waiting`) runs on the server
  while the desktop is disconnected; after connecting, the notification
  "Session is waiting for input" (bay `remote:…:dev.hangar.agents`) is there, badge 1 on the
  server bay and on the app icon, and in the settings under "On the server
  "Testserver"" the job with "succeeded". Pausing, "Run now" and
  deleting take effect in `jobs.json` of the server; after disconnecting the
  group disappears. axe light/dark, Tab through the actions and 200 % zoom without horizontal
  overflow. Collecting without desktop (at most 50), limits against a flooding
  server, time limit and check of the job list: `bridge.test.ts`,
  `connections.test.ts`, `server.test.ts`, `Jobs.test.tsx`.
- **Language and server name** (ADR 0019): The desktop sends its language with
  `auth` and `pair`; the server adopts the one named last, remembers it in
  `<data>/desktop-locale` and tells the bays (`ctx.onLocaleChange`), unless
  `HANGAR_LOCALE` fixes it. Backed by `connections.test.ts` "tells the
  server its language …" (also across a restart, unknown language changes
  nothing), `options.test.ts` "speaks the language of the desktop",
  `bay-runtime.test.ts` and `bays/agents` `index.test.ts`. E2E `server.spec.ts`:
  error in the path form in German, notification "Testserver: Session
  is waiting for input".
- **Tab colors and copy on select** (agent bay): Eight colors per
  session via "Color" in the header of the field, stored in `state.json`
  (`SessionRecord.color`). Backed by `sessions.test.ts` "sets and clears the tab
  color; rejects unknown colors" and "restarts shells … with env, description and
  scrollback" (color after restart), `SessionPane.test.tsx`,
  `ProjectTree.test.tsx`, contrast in `packages/theme/src/index.test.ts`
  (every color at least 4.5:1 against background and both surfaces, light and
  dark; smallest value 5.05:1). E2E `tab-color.spec.ts`: color chosen by tab and
  keyboard, back after restart; `a11y.spec.ts` with colored tab,
  axe light and dark 0 findings. Selected terminal text goes to the clipboard on release of the
  left mouse button: `terminals.test.ts`, E2E
  `terminal-copy.spec.ts` (double click, `clipboard.readText()`). Review:
  `docs/reviews/2026-10-30-tab-colors.md`.
- **Collapsible session header** (2026-12-02): "▴"/"▾" in the window controls
  hides rows 2 and 3 of every session header at once; kept in the bay's
  `localStorage` (`headerCollapsed`). Backed by `SessionPane.test.tsx`
  "collapsible header" (two panes, `aria-expanded`/`aria-controls`, restored
  after remount, `storage` event of another window, open job form stays). E2E
  `header-collapse.spec.ts`: keyboard toggle, `stty size` rows grow when
  collapsed and shrink when expanded, second session collapsed, back after
  restart, axe light and dark 0 findings both states; `a11y.spec.ts` 200 % zoom
  keeps the collapsed first row in the viewport.
- **Grid counts collapsed headers** (2026-12-06): `Workspace.tsx` takes
  `CHROME_COLLAPSED` (158 px instead of 280 px; header measured 184.5 px
  expanded, 62 px collapsed at minimum width) while `headerCollapsed` is set, so
  a 1728 × 1080 window holds four fields of 60 × 16 instead of two. Unit:
  `Workspace.test.tsx` "counts collapsed headers" (toggle via `storage` event lays
  out anew). E2E `header-collapse.spec.ts` "collapsed headers leave room": four
  fields in two rows, a field of the collapsed minimum size holds 60 × 16
  (`stty size`), axe light and dark 0 findings, expanding raises the minimum
  again. Review: `docs/reviews/2026-12-06-agents-grid-collapsed-header.md`.
- **Grid reserves open forms, first shell size** (2026-12-13): `SessionPane` reports
  the height of open env/job forms and handover text, `Workspace.tsx` adds the tallest
  to minimum and floor (unit `Workspace.test.tsx` "reserves the height …"; E2E
  `grid.spec.ts` "open forms above the terminal count …" with a field of minimum size
  holding 60 × 16 below the job form, keyboard open/close, axe light and dark 0 findings;
  `handover.spec.ts` checks the minimum grows by the handover). A new session from the UI
  starts its shell in the terminal's first size, at most 1 s later (`SIZE_WAIT_MS`), not at
  100 × 30 (`sessions.test.ts`, `grid.spec.ts` "a new session starts its shell in the size
  of its field": the shell start equals the one size sent). Restored sessions and handovers
  still start at 100 × 30. Review: `docs/reviews/2026-12-13-agents-grid-limits.md`.
- **Column dividers in the grid** (2026-12-15, ADR 0054): a `separator` between columns
  resizes its two neighbours (drag, arrows, Home/End, double click for equal widths),
  never below a 60-character field; the shells get one new size on release. Weights in
  `localStorage` `columnWidths`, kept after a restart. Unit `grid.test.ts` "column widths";
  E2E `grid-splitter.spec.ts` (6 tests: drag + restart, keyboard + axe light and dark 0
  findings, minimum, double click, three fields, one resize per shell after the drag).
  Rows have no dividers. Review: `docs/reviews/2026-12-15-agents-pane-splitter.md`.
- **Fixed tree header and counts** (2026-11-07): "Add project" stays at the
  top and the session counts at the bottom while the projects scroll; Tab and
  Shift+Tab scroll the focus clear of both (`scroll-padding-block`, WCAG
  2.4.11). E2E `project-order.spec.ts` (window 1000 × 420, six projects,
  axe light and dark 0 findings).
- **Sort sessions** (2026-11-04): `moveSession` (only in the own project,
  places of other projects stay, check of the index) in `sessions.test.ts`,
  channel `session.move` in `index.test.ts`; dragging only within the project,
  marking, aborted dragging and project dragging separately in
  `ProjectTree.test.tsx`; "↑"/"↓" in `ProjectPane.test.tsx`. E2E
  `project-order.spec.ts`: dragging, button of the overview, restart, axe light and
  dark 0 findings (3 of 3 repetitions).
- **Sort and collapse projects, first click** (2026-11-02):
  `moveProject` with check of the index in `sessions.test.ts`, channel
  `project.move` in `index.test.ts`; dragging, aborted dragging, collapsing,
  light "waiting" on the collapsed project and broken stored value in
  `ProjectTree.test.tsx`; "Move project up/down" in `ProjectPane.test.tsx`
  and `App.test.tsx`. E2E `project-order.spec.ts`: native dragging, buttons of the
  overview, collapsing, both back after restart, axe light and dark
  0 findings. `acceptFirstMouse` is only backed in `host.test.ts`; effect
  in an inactive macOS window cannot be checked automatically. Review:
  `docs/reviews/2026-11-02-sort-projects.md`.
- **Settings of bays, "Select copies", session in the project folder,
  grid 60 × 16** (ADR 0023, 0022, 0010): Manifest `settings`, `ctx.settings`,
  store `baySettings` backed by `manifest.test.ts`, `settings.test.ts`,
  `bay-runtime.test.ts`; settings of the bays in `Settings.test.tsx`. Switch per
  session and default for new sessions: `sessions.test.ts`, `index.test.ts`,
  `terminals.test.ts`, `SessionPane.test.tsx`; session in the project folder:
  `sessions.test.ts`, `ProjectTree.test.tsx`, `ProjectPane.test.tsx`. E2E
  `terminal-copy.spec.ts`: switch off by space bar, double click does not copy;
  default in the settings off, new session in the project folder adopts it,
  `pwd -P` shows the project. `grid.spec.ts`: two fields side by side at
  1728 × 1080, the third after zoom 0.5; a field at minimum size holds according to
  `stty size` 60 × 16. `a11y.spec.ts` axe light and dark 0 findings. Review:
  `docs/reviews/2026-10-30-bay-settings.md`.
- **Projects without Git** (ADR 0051): a folder outside any repository is added
  as its real path with `git: false`; sessions only in the folder, no worktree,
  handover, `info/exclude` or Git state. `git.test.ts`, `sessions.test.ts`
  (real path, duplicate, "Not a folder", worktree refused, no details),
  `ProjectPane.test.tsx` (hint instead of Git columns and orphans). E2E
  `m3-agents.spec.ts`: plain folder via the folder dialog, session, `pwd -P`
  shows the real path, overview hint, axe light and dark 0 findings. Review:
  `docs/reviews/2026-12-03-agents-non-git-projects.md`.
- **Bridge, part 10c** (ADR 0019): `ssh` arguments, address check (also against
  options like `-oProxyCommand=…` as host) and tunnel setup backed by
  `packages/bridge/src/tunnel.test.ts`; pairing and restart over the tunnel with
  `apps/server/src/connections.test.ts`. A fake `ssh`
  (`packages/bridge/fixtures/fake-ssh.mjs`) really forwards the port;
  `e2e/server.spec.ts` pairs through it only with the keyboard (focus visible,
  server menu by Enter) and checks sidebar and pairing dialog at 200 % zoom
  (everything reachable, no horizontal overflow). Real SSH run on
  2026-10-30 by hand: OpenSSH 10.3p1 (macOS) against a Docker container
  (Debian, OpenSSH server, Node 24, Linux arm64) with `hangar-server --listen
127.0.0.1:7420` and an echo bay, via `ServerConnections` with own
  ssh config (key, host key via `ssh-keyscan`). Result: fingerprint
  equal to the server log, pairing with code, `invoke` → "hello from
  linux/arm64", after restart of `ServerConnections` and after disconnecting connected
  again, one `ssh` process during the connection and none after;
  wrong user → `SSH failed: nobody@127.0.0.1: Permission denied
(publickey).`, wrong port → `Cannot reach …`. Since ADR 0020 repeatable with
  `pnpm test:ssh` (dev server in Docker, 2026-10-30 3 of 3 green: session of the
  agent bay in the container prints `Linux aarch64`; a process killed hard
  with an open tunnel leaves no `ssh` behind, the local port closes). In
  CI as its own job on Ubuntu (`.github/workflows/ci.yml`, job `ssh`), not run there
  yet (no push). Reconnecting after a drop with 1, 2, 4 …
  at most 30 s pause: `apps/server/src/connections.test.ts` (server gone and
  back; no attempts after disconnecting, removing, wrong key or
  token).
  The desktop app itself with real `ssh` against the dev server: one-off
  Playwright run, pairing via the dialog, terminal shows `uname -sm` →
  `Linux aarch64` in the worktree of the container (not kept as a permanent test).
  Not over a real network (latency, drops).
- **Electron pinned to 45.1.0**: electron-builder needs an exact version.
- **Warning on the first `pnpm install`**: pnpm can only link the `hangar` bin of
  `@hangar/cli` after the build. This is harmless, the app uses
  its own shim.

## Code review (Codex, gpt-6.1-sol)

Review of phases 7 to 10 (2026-10-30, `ec53529..5dfa040`): 11 findings, all
confirmed and fixed with a previously red test, plus two findings from the dev server;
table in [reviews/2026-10-30-phases-7-to-10.md](reviews/2026-10-30-phases-7-to-10.md).

Review of quota bar, sessions in the project folder and field header
(2026-10-30): 4 findings, all confirmed and fixed with a previously red test;
[reviews/2026-10-30-quotas.md](reviews/2026-10-30-quotas.md).

Review of 100 ports per session, terminal replay, mouse modes and the black-orange
UI (2026-10-31, `68a771f`, `96e65a1`, `9502fcd`): 2 findings, both
confirmed and fixed with a previously red test;
[reviews/2026-10-31-ports-terminal-theme.md](reviews/2026-10-31-ports-terminal-theme.md).

Review of the collapsible project bar (2026-10-31): 1 bug and 2 test gaps,
all confirmed and fixed;
[reviews/2026-10-31-project-bar.md](reviews/2026-10-31-project-bar.md).

Review of the shortcuts in the sidebar (2026-11-01, ADR 0027): 3 findings, all
confirmed; 2 fixed with a previously red test, Linux limit (`xdg-open` does not start
executable files) recorded in ADR 0027;
[reviews/2026-11-01-shortcuts.md](reviews/2026-11-01-shortcuts.md).

Review of the tests for completeness, edge cases and multiple clicks (2026-11-01,
ADR 0028): 2 high and 9 medium multiple-click findings, all fixed with a red test;
Codex review of the implementation: 6 findings, all fixed (`removeBay`
during start in the second addendum). The open test gaps are closed;
Codex review of the second addendum: 4 findings, all fixed;
[reviews/2026-11-01-tests-chaos.md](reviews/2026-11-01-tests-chaos.md).

A review of the code produced 17 findings; all were confirmed in the code and fixed with a
test (commits `9b42e82`, `90384dd`, `15963fc`, `60280b3`, `58732e0`,
details in the CHANGELOG under "Fixed"). Not checked by running: the new
`publish` job in `release.yml` (never run) and the Windows behavior of
`hangar.cmd` and PATH (only backed by unit tests).

## Decisions

ADR 0001–0039 under [adr/](adr/), all accepted and implemented: Electron,
monorepo, bus and MCP, bay runtime, sessions and worktrees, permissions,
MCP transport, CLI and hooks, texts and languages, grid and bay windows, relay
(0011, phases 13–17), registry (0012, phases 18–20), scheduler, jobs as own
process, browser bay, functions open to agents, bays in the sidebar, server
without UI, bridge desktop ↔ server, dev server in Docker, password bay,
sessions in the project folder, settings of bays, quota bar, prompt of the
session shell, black-orange UI, shortcuts, multiple clicks, server
in operation, workspaces in the UI, handovers, manifest permissions,
`.bay` packages, installing and rolling back, status "waiting on background",
agent bay in the local server, board bay, sort the sidebar, documentation in
English, projects without Git, column dividers in the grid (0054). Open from 0012: the
index on GitHub Releases (phase 21, parked 2026-12-28). Concepts:
[concept-relay.md](concept-relay.md), [concept-registry.md](concept-registry.md),
[concept-server.md](concept-server.md); Codex review of the concepts in
[reviews/](reviews/2026-10-28-relay-registry.md).
