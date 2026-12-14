# PaperForge

**A local-first open-source LaTeX studio built for privacy, speed, visual coauthoring, diff-based AI editing, and optional real-time collaboration.**

Write in CodeMirror 6 (**LaTeX**) or switch cleanly to **Visual Mode** (ProseMirror + live **KaTeX** equations, drag-and-drop figures, and `.bib` citation picker), view live **Tectonic** PDF builds on a clickable **PDF.js** canvas with bidirectional **SyncTeX**, review diff-based **AI** edits with your own key or local **Ollama**, export Word (`.docx`) drafts via **Pandoc**, migrate **Prism / Overleaf** projects via `.zip`, and collaborate asynchronously over **Git** (with line comments & conflict resolution) or live via **Yjs**—all while keeping your files locally in your folder.

![PaperForge workspace demo](docs/demo.gif)

---

## Why PaperForge?

- **Plain local files, Git sync & comments:** Your `.tex`, `.bib`, `.cls`, `.sty`, figure assets, and `paperforge.comments.json` review threads live directly on disk. Built-in **Git** modal supports `git init`, commits/diffs/restore, `origin` **Pull & Merge** / **Push**, auto-merging comment threads by ID, and a side-by-side **Merge Conflict Resolver**.
- **WYSIWYG Visual Mode (lossless round-trip):** Toggle `.tex` files between **LaTeX** and **Visual** mode backed by ProseMirror + live **KaTeX** math previews, drag-and-drop figure uploads (`/api/project/asset`), and `.bib` citation search (`@ Cite` / `Ctrl+Shift+C`). Untouched blocks stay byte-for-byte verbatim (`LaTeX -> Visual -> LaTeX` passes with 0 unintended edits across all 5 test papers).
- **Local BYOK AI & diff-based research actions:** Bring your own API key for **Claude**, **OpenAI**, or **Gemini** (stored solely in browser `localStorage`, never sent to PaperForge's server) or connect local **Ollama**. Includes explicit per-hunk **Accept / Reject** diffs (`Ctrl+Shift+K`), exact sent-payload inspection, Error Panel **Explain & Fix**, **Cite Check** against `.bib`, figure/table generation, and target journal presets.
- **Optional real-time collaboration (Yjs):** Start **Live Sync** from the toolbar for multi-cursor CodeMirror editing over WebSockets using PaperForge's local `/yjs` endpoint or the standalone sync server (`npm run sync-server`).
- **Zero-wait writing & live diagnostics:** `1.5s` debounced single-flight auto-compile cancels stale builds cleanly, preserves your last good PDF + scroll/zoom position on errors, and shows clickable compiler diagnostics with red editor gutter markers.
- **Multi-file projects & Prism/Overleaf migration:** Sidebar file tree (`+ New`, rename, 2-click delete), smart `main.tex` entry detection, and one-click `.zip` import/export (automatically unwrapping Overleaf/Prism top-level folders).
- **Bidirectional SyncTeX:** Click any PDF page in the HiDPI canvas viewer to jump straight to the exact source line, or press `Ctrl+Shift+J` (**Sync -> PDF**) to highlight the matching location in the PDF.
- **Clean Word (`.docx`) export:** Preprocesses multi-line `align` equations into native Word math (OMML), normalizes `booktabs`/`tabularx`/`\resizebox` tables, resolves `\eqref`/`\autoref`/`\cref` cross-references, embeds local raster figures, and styles documents with [templates/reference.docx](templates/reference.docx).
- **Locked-down local compiler:** Server binds `127.0.0.1`, disables `\write18` (`--untrusted` + preflight scan), stages compiles in isolated temp folders (`60s` timeout, `50 MB` limits), and rejects path traversal (`../`).

---

## Quick Start (< 10 Minutes)

### Option 1: Docker Compose (Fastest — Everything Included)

```bash
git clone <repo-url> paperforge
cd paperforge
docker compose up --build
```

Open **`http://127.0.0.1:4311`** in your browser. Manuscripts persist in `./workspace` and Tectonic packages cache across restarts.

### Option 2: Native Local Install (Windows, macOS, Linux)

Requires **Node.js 22+**, **Git**, **Tectonic** (`0.15+`), and **Pandoc** (`3.1+`). See **[docs/windows-install.md](docs/windows-install.md)** for a step-by-step Windows setup (`scripts/setup-windows.ps1`).

```bash
npm install
npm run build
npm start        # serves production UI + API at http://127.0.0.1:4311
```

For hot-reload development (`127.0.0.1:5173` + API `127.0.0.1:4311`):

```bash
npm run dev
```

---

## Starter Templates & Sample Regression Suite

Pick a template from **Templates** to initialize and compile in one click:
- **IEEE Conference** (`IEEEtran`) — two-column conference starter
- **Springer LNCS** (`llncs`) — Springer computer science proceedings starter
- **Thesis (Multi-Chapter)** (`report`) — multi-chapter layout with `chapters/intro.tex`
- **Generic Article** (`article`) — clean single-column article with `booktabs` & BibTeX

PaperForge's test suite verifies compiler safety, log parsing, file APIs, `.zip` round-trips, SyncTeX, Git revisions, template compilation, and OOXML `.docx` generation across 5 benchmark fixtures in [fixtures/papers/](fixtures/papers/):

```bash
npm test
npm run build
```

---

## Documentation & Contributing

- **[docs/windows-install.md](docs/windows-install.md)** — Windows + Docker `< 10 min` setup guide
- **[docs/self-hosting-sync.md](docs/self-hosting-sync.md)** — Self-hosting the standalone Yjs WebSocket sync server (`SYNC_TOKEN`, TLS, origins)
- **[docs/visual-mode-spec.md](docs/visual-mode-spec.md)** — Visual Mode LaTeX subset spec & round-trip test plan
- **[docs/known-limits.md](docs/known-limits.md)** — Documented Pandoc `.docx`, Visual Mode, AI, and compiler boundaries
- **[docs/roadmap.md](docs/roadmap.md)** — Engineering & post-launch roadmap
- **[CONTRIBUTING.md](CONTRIBUTING.md)** — Architecture overview, coding guardrails, and PR checklist
- **[docs/good-first-issues.md](docs/good-first-issues.md)** — 10 scoped starter issues labelled `good first issue`
- **[docs/spec.md](docs/spec.md)** — Architecture & API contract • **[CONTEXT.md](CONTEXT.md)** — Decision log

## License

[MIT](LICENSE)
