# PaperForge

PaperForge is a local-first, MIT-licensed LaTeX studio. Your `.tex`, `.bib`, and figure files stay on disk in a plain folder.

![PaperForge workspace demo](docs/demo.gif)

## Core features

- **Local files and Git sync:** Store `.tex`, `.bib`, `.cls`, `.sty`, assets, and `paperforge.comments.json` threads in your project folder. Built-in Git tools cover `git init`, commits, diffs, restore, `origin` pull/merge, push, and conflict resolution.
- **Visual mode with lossless round-trip:** Switch `.tex` files between CodeMirror 6 (LaTeX) and ProseMirror (Visual mode). Visual mode includes KaTeX math previews, drag-and-drop image uploads, and a `.bib` citation picker while keeping untouched LaTeX byte-identical.
- **Local BYOK AI assistant:** Connect Claude, OpenAI, Gemini, or local Ollama. API keys stay in browser `localStorage` and never touch the backend. Edits open as per-hunk accept/reject diffs (`Ctrl+Shift+K`) with prompt previews and `.bib` citation checks.
- **Fast builds and diagnostics:** Debounced `1.5s` auto-compile cancels stale runs and keeps the last good PDF visible on errors. Diagnostics highlight red editor gutter markers and jump straight to the failing line.
- **Multi-file projects and Prism import:** Create, rename, or delete files in the sidebar, auto-detect `main.tex`, and import or export `.zip` archives from Prism or Overleaf.
- **Bidirectional SyncTeX:** Click any page in the PDF viewer to jump to the matching source line. Press `Ctrl+Shift+J` in the editor to highlight that line in the PDF.
- **Word export via Pandoc:** Convert `align` environments to native Word equations (OMML), normalize `booktabs` and `tabularx` tables, resolve cross-references, and embed local figures using [templates/reference.docx](templates/reference.docx).
- **Optional live collaboration:** Start Live Sync to edit together in real time over Yjs WebSockets using `/yjs` or the standalone server (`npm run sync-server`).
- **Locked-down local compiler:** Binds to `127.0.0.1`, disables `\write18` (`--untrusted` plus preflight checks), compiles in isolated temp folders (`60s` timeout, `50 MB` cap), and blocks `../` path traversal.

## Quick start

### Option 1: Docker Compose

Run everything inside one container (`Node`, `Tectonic 0.17.0`, and `Pandoc 3.1.11.1`):

```bash
git clone https://github.com/Mylavamsikrishna123/paperforge.git
cd paperforge
docker compose up --build
```

Open `http://127.0.0.1:4311` in your browser. Files persist in `./workspace`, and Tectonic packages cache in a Docker volume.

### Option 2: Native local install

Requires Node.js 22+, Git, Tectonic (`0.15+`), and Pandoc (`3.1+`). Windows users can follow [docs/windows-install.md](docs/windows-install.md) or run `scripts/setup-windows.ps1`.

```bash
npm install
npm run build
npm start        # serves UI and API at http://127.0.0.1:4311
```

For hot-reload development (`127.0.0.1:5173` proxying to `127.0.0.1:4311`):

```bash
npm run dev
```

## Starter templates and test suite

Pick a starter from the **Templates** menu to create and compile a project in one click:

- **IEEE Conference (`IEEEtran`):** Two-column conference paper.
- **Springer LNCS (`llncs`):** Computer science proceedings paper.
- **Thesis (`report`):** Multi-chapter starter with `chapters/intro.tex`.
- **Generic Article (`article`):** Single-column paper with `booktabs` and BibTeX.

Automated tests check compiler safety, log parsing, file APIs, `.zip` round-trips, SyncTeX, Git workflows, templates, Visual round-trips, Yjs sync, and Word export across five fixtures in [fixtures/papers/](fixtures/papers/):

```bash
npm test
npm run build
```

## Documentation and contributing

- [Windows and Docker setup guide](docs/windows-install.md) (`< 10 min` install)
- [Self-hosting the Yjs sync server](docs/self-hosting-sync.md) (`SYNC_TOKEN`, TLS, origins)
- [Visual mode subset spec](docs/visual-mode-spec.md) (supported LaTeX AST and round-trip tests)
- [Known limits](docs/known-limits.md) (Pandoc, Visual mode, AI, and compiler boundaries)
- [Post-launch roadmap](docs/roadmap.md) (stabilization and release plan)
- [Contributing guide](CONTRIBUTING.md) (architecture, rules, and PR checklist)
- [Good first issues](docs/good-first-issues.md) (10 starter tasks)
- [API spec](docs/spec.md) and [decision log](CONTEXT.md)

## License

[MIT](LICENSE)
