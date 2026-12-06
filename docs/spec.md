# PaperForge Specification (`v0.1`)

## 1. Product Goal

> **A local-first web app: write LaTeX on the left, see the compiled PDF on the right, and export `.docx`.**

PaperForge gives researchers a fast, zero-cloud workspace where manuscript source files live as ordinary files in a local folder tracked by Git, Tectonic compiles authentic PDFs, and Pandoc generates `.docx` drafts on demand.

## 2. Explicit Non-Goals (Out of Scope for v0.1)

To keep scope tight and shippable:
- **No real-time multiplayer collaboration** (Git + plain files handle collaboration).
- **No built-in AI assistant / LLM chat box**.
- **No bespoke Word layout engine or tracked-changes editor** (`.docx` export delegates to Pandoc; known formatting boundaries are documented transparently).
- **No cloud accounts, databases, or hosted file storage**.

## 3. Target Architecture & Project Layout

```text
paperforge/
├── apps/
│   ├── web/          # React + Vite + TypeScript + CodeMirror 6 UI
│   └── server/       # Tiny Node + TypeScript local HTTP server (Tectonic + Pandoc + local folder FS)
├── templates/        # Minimal starter templates (IEEE, Springer LNCS, Thesis)
├── fixtures/papers/  # 5 real academic papers used as automated conversion regression tests
├── docs/
│   ├── spec.md
│   └── known-conversion-limits.md
├── CONTEXT.md
├── docker-compose.yml
├── Dockerfile
├── LICENSE
└── README.md
```

## 4. Core User Workflows & Acceptance Criteria

### Week 1 — Skeleton
1. **Editor + Split Preview:**
   - Left pane: CodeMirror 6 editor with LaTeX syntax highlighting.
   - Right pane: Embedded PDF viewer showing the latest compiled PDF.
2. **Compile & Diagnostics:**
   - Explicit **Compile** button plus **auto-compile on save** (`Ctrl+S` / `Cmd+S`).
   - Server invokes `tectonic` inside the active project directory and returns PDF bytes on success or structured diagnostics (`line`, `column`, `severity`, `message`) on failure.
   - Compiler errors map back into inline CodeMirror diagnostics without crashing the preview pane.
3. **Local Folder Open / Save:**
   - Users open an existing local folder (plain `.tex`, `.bib`, images) and save changes directly back to disk with path-traversal protection strictly confining reads/writes inside the opened project root.

### Week 2 — Differentiator
1. **`.docx` Export via Pandoc:**
   - Server invokes `pandoc` (using `--citeproc` + project `.bib` when present) to export `.docx`.
   - Verified automatically against a 5-paper regression suite (`fixtures/papers/`).
2. **Starter Templates:**
   - Clean template picker for **IEEE**, **Springer LNCS**, and **Thesis** (writes standard `.tex` + `.bib` starter files to the selected project folder).
3. **Honest Limits & Reproducible Packaging:**
   - Document Pandoc conversion limits in [known-conversion-limits.md](known-conversion-limits.md).
   - Provide `Dockerfile` and `docker-compose.yml` bundling Node, Tectonic, and Pandoc so `docker compose up` works identically on any OS.

## 5. Local Server HTTP Contract (`127.0.0.1` only)

- `GET /api/health` — Returns runtime availability of `tectonic` and `pandoc` binaries.
- `GET /api/project/files` / `GET /api/project/file?path=...` / `PUT /api/project/file` — Lists, reads, and writes plain files strictly within the configured workspace root (`403` on path traversal).
- `POST /api/compile` — Runs `tectonic` on the target `.tex` entry file; returns compiled PDF metadata/bytes (`application/pdf` or structured JSON diagnostics).
- `POST /api/export-docx` — Runs `pandoc` on the entry `.tex` + `.bib`; returns `application/vnd.openxmlformats-officedocument.wordprocessingml.document`.

## 6. Security & Reliability Guardrails

- Server binds strictly to loopback (`127.0.0.1` by default, or explicit container bind in Docker) and rejects path traversal outside the opened project root.
- Spawned `tectonic` and `pandoc` child processes execute with fixed timeouts, argument arrays (no shell interpolation), and captured stdout/stderr.
- Clear actionable error messages when `tectonic` or `pandoc` is missing on native hosts.
