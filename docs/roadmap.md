# PaperForge: Post-Launch Roadmap (Weeks 6–15+)

> Baseline `v0.1.0-rc1` covers the local-first LaTeX editor, Tectonic PDF compilation + SyncTeX, structured diagnostics + debounced compile queue, PKZIP import/export, Pandoc DOCX pipeline, and local Git versioning.
> Weeks 6+ are gated on real user feedback collected during launch week.

## Phase 1: Stabilize After Launch (Weeks 6–7)

| Week | Focus | Done when | Status |
|---|---|---|---|
| **6** | Triage every issue from launch; fix crashes, install issues, and compile failures (`v0.1.1`, `v0.1.2`) | No open crash or install bugs older than 3 days | Pending launch |
| **7** | Interview 5–10 real users (including Prism refugees) and summarize pain points in [user-feedback.md](user-feedback.md) | Ranked list of top 5 user pain points documented | Template ready |

**Checkpoint:** If users struggle primarily with installation, compiling, or DOCX fidelity, defer Phase 2 and spend Weeks 8–9 fixing core reliability first.

## Phase 2: AI Assistant (Weeks 8–10)

| Week | Focus | Done when | Status |
|---|---|---|---|
| **8** | **Provider layer:** BYOK for Claude, OpenAI, Gemini, plus local Ollama models; keys stay strictly local | Switch providers/models in settings; test prompt succeeds per provider | Done |
| **9** | **Diff-based editing:** Selection actions returning per-hunk accept/reject diffs | No AI edit lands without explicit user acceptance | Done |
| **10** | **Research-aware actions:** Error explanations, figure/table generation, BibTeX citation verification, target journal rewrites | Each action works on real manuscripts without breaking compilation | Done |

**AI Guardrails:**
- Never invent citations — validate keys against project `.bib` files and flag unknowns.
- Always present diffs for explicit approval.
- Let users inspect the exact prompt text before sending it to any model.

## Phase 3: Visual Mode (Weeks 11–13)

| Week | Focus | Done when | Status |
|---|---|---|---|
| **11** | Scope subset (sections, paragraphs, bold/italic, lists, equations, figures, tables, citations, raw LaTeX fallback) & round-trip test plan | Spec + round-trip suite written | Done |
| **12** | Tiptap / ProseMirror editor bidirectional mapping for supported subset | `LaTeX -> Visual -> LaTeX` on the 5 regression papers introduces zero unintended edits | Done |
| **13** | Live equation preview, figure drop, citation picker | Non-LaTeX coauthor can edit a section cleanly | Done |

**Checkpoint:** Do not ship Visual mode until round-trip tests pass without corrupting source formatting; fall back to a "beta, sections only" scope if needed.

## Phase 4: Collaboration (Week 14+)

| Week | Focus | Done when | Status |
|---|---|---|---|
| **14** | Async collaboration via Git sharing and project-stored comments | Two collaborators exchange edits via Git without unresolvable conflicts | Done |
| **15+** | Real-time co-editing via Yjs + optional self-hostable sync server | Two cursors edit the same file simultaneously with zero data loss | Done |

## Metrics & Cadence

- **Release cadence:** Target a short-changelog patch/minor release every 2 weeks.
- **Metrics tracked:** Weekly active users, returning contributors, and GitHub stars.
