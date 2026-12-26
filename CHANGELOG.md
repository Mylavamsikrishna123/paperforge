# Changelog

All notable changes to PaperForge are documented in this file.

## [0.2.1] - 2026-12-26

### Fixed
- **Server Security & Confinement (`security.ts`, `server.ts`, `index.ts`, `yjsSync.ts`):** Blocked `Sec-Fetch-Site: cross-site` requests, required `Content-Type: application/json` for JSON bodies, confined `POST /api/project/open` via `allowedOpenRoots` (enabled when `ALLOW_NON_LOOPBACK=1` or `CONFINE_WORKSPACE=1`) while blocking filesystem roots, added `429` rate limiting on `/api/compile` and `/api/export-docx`, and switched Yjs `SYNC_TOKEN` validation to constant-time `crypto.timingSafeEqual`.
- **Responsive Layout, Contrast & Bundle Splitting (`styles.css`, `App.tsx`, `vite.config.ts`):** Fixed CodeMirror overflow containment below `900px`, added a collapsible mobile `Files` toggle and `44px` swipeable mobile toolbar (`0` broken / `0` weak across phone/tablet in `100x shots`), improved small-text accent contrast (`--accent-text`), and lazy-loaded `PdfViewer`/`VisualEditor` with vendor chunk splitting (`97.14 kB` main bundle).
- **Frontend Safety & State Sync (`VisualEditor.tsx`, `PdfViewer.tsx`, `LatexEditor.tsx`, `App.tsx`):** HTML-escaped the KaTeX `catch` fallback, split PDF document loading from canvas rendering, cleared/reloaded `projectAssets`, `comments`, and Yjs `collabConn` across workspace switches, and stopped dispatching lint transactions on every keystroke.
- **Documentation (`README.md`):** Tightened documentation readability (`slop 2.5/1k`).

## [0.2.0] - 2026-12-25

### Added
- **BYOK AI Provider Layer & Local Ollama (`aiProviders.ts`, `AiSettingsModal.tsx`):** Configure Claude, OpenAI, Gemini (stored locally in browser `localStorage`, never sent to PaperForge servers) or local Ollama via a loopback-only bridge (`/api/ai/ollama/*`), with redacted outgoing payload inspection and an inline test-prompt runner.
- **Diff-Based AI Editing & Research Actions (`aiDiff.ts`, `AiEditModal.tsx`):** Selection edits (`Tighten this`, `Fix grammar`, `Generate / Convert Table`, `Generate Figure`, `Rewrite for Journal Style`) with explicit per-hunk **Accept / Reject**, exact prompt preview, Error Panel **Explain & Fix**, project-wide `.bib` citation audits (**Cite Check**), and figure asset validation.
- **Visual Mode (`visualDoc.ts`, `visualProseMirror.ts`, `VisualEditor.tsx`):** Lossless `LaTeX <-> Visual` switching powered by ProseMirror + live **KaTeX** equation previews, drag-and-drop figure uploads (`/api/project/asset`), and a searchable `.bib` citation picker (`@ Cite` / `Ctrl+Shift+C`), keeping untouched LaTeX blocks byte-for-byte identical.
- **Async & Real-Time Collaboration (`comments.ts`, `git.ts`, `yjsSync.ts`, `yjsClient.ts`):** Project-stored Git-synced comments (`paperforge.comments.json`), remote `origin` **Pull & Merge** / **Push** with comment ID auto-merging and side-by-side merge conflict resolution, plus optional real-time Yjs multi-cursor co-editing and a standalone self-hostable sync server (`npm run sync-server`).

### Fixed
- Single-flight `1.5s` debounced auto-compile queue (`CompileQueue`) preserving the last successful PDF, scroll position, and zoom across recompiles, alongside a 60s server compile timeout diagnostic and fallback error reporting.
- Responsive wrapping for the editor topbar and Visual Mode toolbar at `1440x900` viewports, plus `node:22-trixie-slim` + `libgraphite2-3` runtime dependencies in `Dockerfile` for `Tectonic 0.17.0`.

## [0.1.0-rc1] - 2026-12-06

### Added
- Local-first Node + TypeScript server, CodeMirror 6 editor, isolated Tectonic PDF compilation, structured `--keep-logs` diagnostics parser + gutter markers, and PDF.js canvas preview with bidirectional SyncTeX.
- Multi-file tree (`main.tex` detection, create/rename/delete), Prism/Overleaf PKZIP `.zip` import/export, starter templates (IEEE, Springer LNCS, Thesis, Article), Pandoc `.docx` export with OMML math & `booktabs`/`tabularx` cleanup, and local Git versioning.
