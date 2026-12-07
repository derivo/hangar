# Review: grid counts collapsed session headers (2026-12-06)

Reviewer: Codex (`codex exec -s read-only`), on the staged diff against `origin/main` of
`feat/agents-grid-collapsed-header`. Focus: the min/floor computation in `Workspace.tsx`, the
re-layout on a toggle (`useHeaderCollapsed`, local toggle and `storage` event), cases where a
field of the collapsed minimum size could hold fewer than 60 × 16 characters, tests and docs.
Codex confirmed the arithmetic (280 − (184.5 − 62) = 157.5, rounded up to 158), that minimum
and floor use the same formulas as before, and that `Workspace` is notified by both the local
toggle and the `storage` event. The findings were checked against the code.

| #   | Sev. | Finding                                                                                                                                                                 | Verdict                                                                                                                                                                                                                                                                                   | Change                      |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 1   | P2   | The fixed margin does not count open env/job forms below the header, handover text or a multi-line status bar; with such content a field of minimum size has fewer rows | Correct, but inherited: `CHROME` (expanded) never counted these either, and Codex rates it as no regression. The 60 × 16 guarantee holds for a session without extra content; fields with more content may shrink as before (ADR 0048). Measuring live content would be a separate change | None; kept as a known limit |
| 2   | P3   | `docs/STATUS.md` names this review file, which did not exist yet                                                                                                        | Correct at review time: the record is written after the review                                                                                                                                                                                                                            | This file                   |

Note from Codex: the expand path of the E2E test checks the minimum height and the locked
"Add field", not the arrangement of the fields. Left as is: the arrangement follows from
`layout()` with the minimum, which `grid.test.ts` covers.
