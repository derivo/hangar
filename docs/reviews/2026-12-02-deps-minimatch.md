# Review: minimatch override to 11.0.7 (2026-12-02)

Scope: `pnpm-workspace.yaml` override `minimatch@>=7.0.0 <11.0.7: 11.0.7` and the
resulting `pnpm-lock.yaml` change (Dependabot alert 10, GHSA-cf2h-pxjq-68xw).

Reviewer: Codex (`codex exec -s read-only`).

Result: no concrete problems. Override and lockfile are consistent, `pnpm why`
shows `app-builder-lib` and `typedoc` on 11.0.7, eslint and typedoc still run.
Codex did not run the full build and test suite; the gates were run separately
(lint, typecheck and test exit 0).
