# Architecture & Context (`CONTEXT.md`)

> Read this at the start of every session before making changes.

## Core Product Decision

PaperForge is a narrow, local-first academic writing tool:
**CodeMirror 6 LaTeX editor (left) + Tectonic compiled PDF preview (right) + Pandoc `.docx` export + plain local files with Git.**

## Technology Choices

| Layer | Choice | Rationale |
|---|---|---|
| Frontend | React + Vite + TypeScript + CodeMirror 6 | Well-documented ecosystem, fast HMR, crisp inline diagnostics via `@codemirror/lint` |
| Backend | Node + TypeScript (`apps/server`) | Same language/tooling as frontend; wraps OS child processes (`tectonic`, `pandoc`) cleanly |
| PDF Compiler | `tectonic` | Self-contained modern TeX engine that auto-fetches packages without needing a 4 GB TeX Live install |
| DOCX Converter | `pandoc` | Standard LaTeX-to-DOCX tool; outputs clean `.docx` from `.tex` + `.bib` (`--citeproc`) |
| Packaging | Docker + `docker compose up` | Eliminates binary installation drift across Windows, macOS, and Linux |

## Engineering Workflow Rules

1. **Spec first, small diffs next:** Implement one scoped milestone at a time from [docs/spec.md](docs/spec.md).
2. **Commit every working milestone cleanly.**
3. **Conversion regression safety:** Every LaTeX -> `.docx` change must pass the 5-paper test suite once fixtures are added under `fixtures/papers/`.
4. **No shell interpolation:** Always invoke `tectonic` and `pandoc` via `spawn`/`execFile` argument arrays with timeouts and confined working directories.

## Local Machine Notes (Current Dev Environment)

- OS: Windows (PowerShell 5.1)
- Available locally: `node v24.18.0`, `npm 11.16.0`, `Tectonic 0.17.0` (`%LOCALAPPDATA%\PaperForge\bin\tectonic.exe`), `Pandoc 3.14` (`%LOCALAPPDATA%\Pandoc\pandoc.exe`)
- Not installed on host: `docker`

## Recent Progress

- **Weeks 1 & 2:** Core Node/TS server + CodeMirror 6 + PDF preview, IEEE/Springer/Thesis templates, Pandoc `.docx` export, 5-paper regression suite, Docker setup.
- **Week 3 Mon (Error Panel):** Added clickable diagnostics drawer in [App.tsx](apps/web/src/App.tsx) with severity sorting, deduplication, raw log toggle, and cursor/scroll jump-to-line in [LatexEditor.tsx](apps/web/src/components/LatexEditor.tsx) while keeping the last compiled PDF visible on compile failures.
- **Week 3 Tue (Auto-Compile):** Added `1.5s` debounced auto-compile on typing, `AbortController` / `execFile` `AbortSignal` cancellation for in-flight compiles, status indicator (`idle` / `compiling` / `ok` / `error`), and last-good-PDF preservation on compile failures.
- **Week 3 Wed (Multi-File Projects):** Added `detectMainTex` scoring entry detection in [server.ts](apps/server/src/server.ts), `POST /api/project/file/rename` & `DELETE /api/project/file` endpoints with `safeResolveInside` bounds, and [FileTree.tsx](apps/web/src/components/FileTree.tsx) UI (create, inline rename, 2-click delete, `MAIN` badge, split-section compilation against the detected main entry). Verified with multi-file `elektr.cls` + `\input` compile and CRUD tests.
- **Week 3 Thu (Zip Import & Export):** Added zero-dependency PKZIP codec in [zip.ts](apps/server/src/zip.ts) (CRC32 verification, zip-bomb & traversal limits, Overleaf/Prism wrapper directory unwrapping), `POST /api/project/import-zip` & `GET /api/project/export-zip` in [server.ts](apps/server/src/server.ts), and topbar `Import .zip` / `Download .zip` buttons in [App.tsx](apps/web/src/App.tsx).
- **Week 3 Fri (Security Pass):** Hardened [compiler.ts](apps/server/src/compiler.ts) (temp-directory workspace staging, `scanTexSecurity` blocking `\write18` & `/etc/passwd`/`../` escapes, `--untrusted` flag, `60s` timeout & `50 MB` caps, Pandoc `--sandbox`), [security.ts](apps/server/src/security.ts) (strict `Host` + colon/traversal checks), [index.ts](apps/server/src/index.ts) (`127.0.0.1` loopback binding by default), and `mem_limit: 1g` in [docker-compose.yml](docker-compose.yml).
- **Week 3 Sat (SyncTeX):** Added SyncTeX v1 parser & forward/reverse lookup in [synctex.ts](apps/server/src/synctex.ts), enabled `--synctex` during isolated Tectonic compiles in [compiler.ts](apps/server/src/compiler.ts), exposed `/api/synctex/forward` & `/api/synctex/reverse` in [server.ts](apps/server/src/server.ts), and replaced Chrome's PDF iframe with a `pdfjs-dist` Canvas viewer ([PdfViewer.tsx](apps/web/src/components/PdfViewer.tsx)) supporting click-to-source and `Sync -> PDF` (`Ctrl+Shift+J`) highlights.
- **Week 3 Sun (Buffer & Tests):** Normalized Windows drive-letter & staged temp paths in `parseTexDiagnostics`, added regular-file validation on `GET /api/project/file`, cleared stale SyncTeX state on ZIP import and template apply, and expanded automated coverage for the log parser and File API edge cases.
- **Week 4 Mon–Tue (DOCX Fix Pass):** Added [docxPrep.ts](apps/server/src/docxPrep.ts) (recursive `\input`/`\include` flattening, clean `align` splitting to native Word OMML equations without `&amp;`, `tabularx`/`booktabs`/`\resizebox` normalization, `\eqref`/`\autoref`/`\cref` & figure/table numbering, IEEE/LNCS author metadata, raster image discovery & vector placeholders), generated academic [reference.docx](templates/reference.docx) via [generate-reference-docx.mjs](scripts/generate-reference-docx.mjs), and verified all 5 regression papers + PNG embedding via `decodeZip` OOXML inspection.
- **Week 4 Wed (Git Integration):** Added safe `execFile`-based [git.ts](apps/server/src/git.ts) (`ensureProjectGitRepo` on `ensureStarterProject` with LaTeX `.gitignore`, `getGitStatus`, `commitProjectChanges`, hash-validated `getCommitDiff` and non-detached `restoreCommitVersion`), `/api/git/*` routes in [server.ts](apps/server/src/server.ts), and [GitModal.tsx](apps/web/src/components/GitModal.tsx) (commit form, change badges, history list, colorized diff viewer, and 2-click restore).
- **Week 4 Thu (Templates):** Added [templates/article](templates/article/main.tex) generic article starter alongside IEEE, Springer LNCS, and Thesis; wired one-click auto-compile on template apply in [App.tsx](apps/web/src/App.tsx); and verified all 4 starter templates compile cleanly to both PDF (Tectonic) and DOCX (Pandoc).
- **Week 4 Fri (Packaging):** Updated [Dockerfile](Dockerfile) (added `fontconfig`, `git`, cache volume, and `HEALTHCHECK`), [docker-compose.yml](docker-compose.yml) (persistent `tectonic_cache` volume + `ALLOW_NON_LOOPBACK=1`), added production `npm start` launcher [scripts/start.mjs](scripts/start.mjs), automated Windows installer [scripts/setup-windows.ps1](scripts/setup-windows.ps1), and <10 min guide [docs/windows-install.md](docs/windows-install.md).
- **Week 4 Sat (Public-Readiness):** Fixed `.mjs` static worker MIME type in [server.ts](apps/server/src/server.ts) & [styles.css](apps/web/src/styles.css) modal overflow verified via live headless browser, generated public-sample animated [docs/demo.gif](docs/demo.gif), updated [docs/known-limits.md](docs/known-limits.md), authored [CONTRIBUTING.md](CONTRIBUTING.md) & [docs/good-first-issues.md](docs/good-first-issues.md) (10 `good first issue` starters), and overhauled [README.md](README.md).
- **Week 4 Sun (Release Rehearsal `v0.1.0-rc1`):** Rehearsed clean-clone installation (`git clone` -> `npm ci` -> `npm run build` -> `npm test` 21/21 pass -> live production `scripts/start.mjs` E2E test covering static UI + `.mjs` worker, template apply, PDF compile, SyncTeX forward/reverse, DOCX export, ZIP round-trip, and Git commit) and tagged `v0.1.0-rc1`.
- **Next:** Public launch week (Weeks 3–4 roadmap complete; ready for optional AI diff assistant in Week 5).

## Diagnostics

- **Pure parser:** [logParser.ts](apps/server/src/logParser.ts) exports `parseTexDiagnostics(logText, defaultFile, stageDir?)` with zero filesystem I/O, returning deduplicated `{ file, line, column, severity, message, raw }` objects (`severity`: `"error" | "warning" | "info"`, `line: null` when unknown).
- **Inputs & sorting:** Combines Tectonic CLI stderr/stdout with the `--keep-logs` TeX `.log` file (tracking active `(...)` file nesting, classic `! ...` + `l.<n>` errors, `LaTeX Warning:` / `Package ... Warning:` with `on input line N`, and `Overfull`/`Underfull` boxes), sorted errors-first then warnings/info.
- **API & UI integration:** `POST /api/compile` attaches diagnostics both on `422` failures and on `200` PDF responses (`format: "json"` payload + `X-Compile-Diagnostics` header), surfaced in the collapsible Error Panel badge (`N errors, M warnings`) and inline `@codemirror/lint` gutter/underlines (supporting extensionless `\input` names such as `body` -> `body.tex`).

## Compile pipeline

- **Debounced single-flight queue:** [compileQueue.ts](apps/web/src/compileQueue.ts) (`CompileQueue`) debounces typing edits at `1500 ms` (`scheduleDebounced`), runs immediate compiles on `Ctrl/Cmd+S` (`triggerNow`), enforces at most one in-flight compile at a time, coalesces mid-compile edits into one follow-up compile, and discards out-of-order/reset responses via monotonic `requestId` checks.
- **UI persistence & failure recovery:** [App.tsx](apps/web/src/App.tsx) persists the `"Auto-compile"` toggle in `localStorage` (`paperforge.autoCompile`, guarded with `try/catch`), renders the toolbar status pill (`Idle` / `Compiling…` / `Compiled in X ms` / `Failed (N errors)`), and preserves both the last successful PDF URL and the [PdfViewer.tsx](apps/web/src/components/PdfViewer.tsx) scroll position and zoom across recompiles alongside a `"Showing last successful build — N errors"` banner linking to the error panel.
- **Server cancellation & timeout:** [server.ts](apps/server/src/server.ts) tracks one active `AbortController` per project to cancel superseded requests, while [compiler.ts](apps/server/src/compiler.ts) enforces `MAX_COMPILE_TIMEOUT_MS` (`60_000 ms`, overridable via `compileTimeoutMs` in tests), killing hung Tectonic processes and returning a `"Compile timed out"` error diagnostic.

## AI Provider Layer (Week 8)

- **Strictly local BYOK & multi-provider client:** [aiProviders.ts](apps/web/src/aiProviders.ts) implements direct browser requests for **Claude** (`api.anthropic.com`), **OpenAI** (`api.openai.com`), **Google Gemini** (`generativelanguage.googleapis.com`), and local **Ollama** (`127.0.0.1:11434`), with API keys persisted solely in browser `localStorage` (`paperforge.ai.settings`, `try/catch` guarded) and never sent to PaperForge's backend.
- **Settings UI & payload transparency:** [AiSettingsModal.tsx](apps/web/src/components/AiSettingsModal.tsx) lets users switch providers and preset/custom models, inspect redacted outgoing payloads before running a test prompt, and scan installed Ollama models (falling back cleanly to `/api/ai/ollama/*` in [server.ts](apps/server/src/server.ts), a keyless loopback-only bridge rejecting non-loopback targets and API keys).
- **Diff-based editing (Week 9):** [aiDiff.ts](apps/web/src/aiDiff.ts) and [AiEditModal.tsx](apps/web/src/components/AiEditModal.tsx) wire editor selection (`LatexEditor` selection tracking + `Ctrl+Shift+K`) to `"Tighten this"`, `"Fix grammar"`, `"Generate / Convert Table"`, and custom actions, displaying the exact sent prompt preview, `.bib` unknown-citation warnings (`extractBibKeys` / `findUnknownCitations`), and line-level per-hunk **Accept / Reject** review where pending or rejected hunks never mutate the editor.
- **Research-aware actions (Week 10):** [server.ts](apps/server/src/server.ts) includes project image `assets` in `/api/project/files`; Error Panel rows provide `Explain & Fix` (using `extractErrorContextWindow` + `<explanation>`/`<replacement>` parsing); `Cite Check` / `auditProjectCitations` validates `.tex` citations against project `.bib` files; figure generation validates paths via `findMissingFigureAssets` (falling back to compilable `\fbox` placeholders); and target journal presets (`IEEE`, `Springer LNCS`, `TUBITAK TJEECS`, `Nature / Science`, custom) guide style rewrites.
- **Post-launch sequence:** [docs/roadmap.md](docs/roadmap.md) and [docs/user-feedback.md](docs/user-feedback.md) hold the Weeks 6–15+ rollout plan and post-launch interview template.

## Visual Mode AST (Week 11)

- **Specification & round-trip test plan:** [docs/visual-mode-spec.md](docs/visual-mode-spec.md) defines the supported LaTeX subset (`section`/`subsection`/`subsubsection`, paragraphs, bold/italic/code, inline & display math, lists, figures, tables, citations/cross-refs, raw fallbacks) and the Week 12 checkpoint gates.
- **Lossless parser/serializer:** [visualDoc.ts](apps/web/src/visualDoc.ts) preserves verbatim preamble, `\end{document}` postamble, `leadingTrivia`, and untouched `rawSource` blocks (`dirty: false`), re-serializing only explicitly modified nodes (`updateVisualBlock`) so untouched source stays byte-for-byte identical across all 5 regression papers and 4 starter templates (`visualDoc.test.ts`).
- **ProseMirror Visual editor (Week 12):** [visualProseMirror.ts](apps/web/src/visualProseMirror.ts) maps `VisualDocument` to/from ProseMirror (`prosemirror-model`/`state`/`view`/`history`/`commands`), preserving untouched blocks verbatim by semantic comparison so `LaTeX -> Visual -> LaTeX` produces zero unintended edits across all 5 regression papers (`visualProseMirror.test.ts`). [VisualEditor.tsx](apps/web/src/components/VisualEditor.tsx) + `.mode-switch` in [App.tsx](apps/web/src/App.tsx) toggle `.tex` files smoothly between `LaTeX` (CodeMirror 6) and `Visual` (ProseMirror + block/atom inspector).
- **Visual Mode Polish (Week 13):** [VisualEditor.tsx](apps/web/src/components/VisualEditor.tsx) renders live `katex` equations inline and inside the equation inspector (`MATH_SNIPPETS`), uploads dragged-and-dropped images via `POST /api/project/asset` (previewed via `GET /api/project/asset` in [server.ts](apps/server/src/server.ts)), inserts bullet/numbered lists, and searches/inserts `.bib` keys through `extractBibEntries` (`@ Cite` / `Ctrl+Shift+C`).

## Async Collaboration (Week 14)

- **Git-synced review comments:** [comments.ts](apps/server/src/comments.ts) persists line-anchored threads (`paperforge.comments.json`) via `/api/comments*` and exposes [CommentsModal.tsx](apps/web/src/components/CommentsModal.tsx) with unresolved/file filters, inline replies, and line jumps.
- **Git sharing & guided conflict resolution:** [git.ts](apps/server/src/git.ts) adds `configureGitRemote`, `pullAndMergeRemote` (auto-merging `paperforge.comments.json` by ID cleanly via `mergeCommentLists`), `pushGitBranch`, and hunk-level `parseConflictBlocks`/`resolveConflictedFile`, surfaced in [GitModal.tsx](apps/web/src/components/GitModal.tsx) (`collabAsync.test.ts`).

## Real-Time Yjs Collaboration (Week 15+)

- **Self-hostable sync server:** [yjsSync.ts](apps/server/src/yjsSync.ts) implements multi-room `y-protocols` sync + awareness over WebSockets (`ws`), attached at `/yjs` in [index.ts](apps/server/src/index.ts) (proxied in [vite.config.ts](apps/web/vite.config.ts)) and runnable standalone via [syncServerCli.ts](apps/server/src/syncServerCli.ts) / `npm run sync-server` with `SYNC_TOKEN` and `SYNC_ALLOWED_ORIGINS` protections ([docs/self-hosting-sync.md](docs/self-hosting-sync.md)).
- **Live multi-cursor CodeMirror client:** [yjsClient.ts](apps/web/src/yjsClient.ts) + `yCollab` in [LatexEditor.tsx](apps/web/src/components/LatexEditor.tsx) + [LiveCollabModal.tsx](apps/web/src/components/LiveCollabModal.tsx) handle atomic first-peer seeding (`paperforge-meta.initialized` flag), shared colored cursors, and CRDT convergence verified end-to-end across concurrent WebSocket peers (`yjsSync.test.ts`).
