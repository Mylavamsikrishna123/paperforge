# Contributing to PaperForge

Thank you for helping make local-first academic writing fast, safe, and frustration-free!

## Quick Dev Setup

1. Clone the repository and ensure **Node.js 22+ or 24+** and **Git** are installed.
2. For local compilation and Word export tests, install **Tectonic** (`0.15+`) and **Pandoc** (`3.1+`) — see [docs/windows-install.md](docs/windows-install.md) or run via `docker compose up --build`.
3. Install dependencies and start dev servers:

```bash
npm install
npm run dev
```

- Web UI (`apps/web`): `http://127.0.0.1:5173`
- API server (`apps/server`): `http://127.0.0.1:4311`

## Repository Architecture

- [apps/server/src/](apps/server/src/) — Dependency-free Node TypeScript backend:
  - `index.ts` — CLI / loopback-first HTTP entrypoint (`127.0.0.1:4311`).
  - `server.ts` — Workspace file CRUD, templates, ZIP, SyncTeX, Git, and compile endpoints.
  - `compiler.ts` — Isolated temp-directory staging, TeX security preflight (`scanTexSecurity`), Tectonic & Pandoc invocations, and diagnostics parser.
  - `docxPrep.ts` — LaTeX-to-Pandoc preprocessor for `align`, `tabularx`, `booktabs`, `\eqref`/`\autoref`/`\cref`, captions, and images.
  - `synctex.ts` — SyncTeX v1 `.synctex.gz` parser and forward/reverse lookups.
  - `zip.ts` — Pure Node `zlib` PKZIP codec with CRC32 & traversal validation.
  - `git.ts` — Array-arg `execFile` Git wrapper (no shell interpolation).
  - `security.ts` — `safeResolveInside` confinement & loopback checks.
- [apps/web/src/](apps/web/src/) — React 19 + Vite + CodeMirror 6 + `pdfjs-dist` Canvas viewer UI.
- [templates/](templates/) — One-click starter templates (`ieee`, `springer`, `thesis`, `article`) and `reference.docx`.
- [fixtures/papers/](fixtures/papers/) — 5 benchmark papers used for DOCX & compiler regression testing.

## Engineering Guardrails

1. **No shell interpolation:** Always spawn `tectonic`, `pandoc`, and `git` via `execFile` / `spawn` argument arrays—never concatenate user inputs into shell commands.
2. **Validate paths strictly:** Pass every workspace-relative path from APIs or `.zip` entries through `safeResolveInside(rootDir, relPath)`.
3. **Keep core lean:** Avoid adding heavy runtime dependencies without discussion; keep server modules cleanly testable with `node --test`.
4. **Tests before PRs:** Always run both the full backend/regression test suite and production build:

```bash
npm test
npm run build
```

## Looking for a Starter Task?

Check our 10 curated starter tasks in **[docs/good-first-issues.md](docs/good-first-issues.md)** (labelled `good first issue`).
