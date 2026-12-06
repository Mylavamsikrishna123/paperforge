# PaperForge

**A local-first academic writing studio: edit LaTeX on the left, view the compiled PDF on the right, and export `.docx` through Pandoc.**

Built with plain files in a local folder + Git, a React/CodeMirror 6 editor, a tiny local Node/TypeScript server running [Tectonic](https://tectonic-typesetting.github.io/) and [Pandoc](https://pandoc.org/), and Docker for reproducible one-command setup.

## Goals

- Write LaTeX in a clean CodeMirror 6 editor with auto-compile on save and inline compile errors.
- Preview the real compiled PDF side-by-side via Tectonic.
- Open and save plain `.tex` / `.bib` / asset files directly in a local project folder (Git-friendly).
- Export `.docx` cleanly via Pandoc, backed by a regression suite of 5 real academic papers.
- Ship a single `docker compose up` setup alongside native local development.

See [docs/spec.md](docs/spec.md) for the complete scope, API contract, and non-goals, and [CONTEXT.md](CONTEXT.md) for architecture decisions.

## Stack

- **Frontend:** React + Vite + TypeScript + CodeMirror 6 (LaTeX mode)
- **Local Server:** Node + TypeScript invoking `tectonic` (PDF) and `pandoc` (`.docx`)
- **Storage:** Plain files in a local project folder + Git
- **Packaging:** Docker (`docker compose up`)

## Quick Start (Docker — Recommended)

Runs PaperForge with **Tectonic** and **Pandoc** preinstalled, mounting `./workspace` as your local project folder:

```bash
docker compose up --build
```

Open `http://127.0.0.1:4311` in your browser.

## Quick Start (Local Dev)

Requires **Node.js 22+ / 24+** (`tectonic` and `pandoc` on `PATH` when compiling/exporting natively):

```bash
npm install
npm run dev      # starts local server (127.0.0.1:4311) + Vite UI (127.0.0.1:5173)
```

Run tests (including the 5-paper regression suite under `fixtures/papers/`) and production build:

```bash
npm test
npm run build
```

See [docs/known-conversion-limits.md](docs/known-conversion-limits.md) for documented LaTeX -> `.docx` conversion boundaries.

## Roadmap

- **Week 1 (Skeleton):** Repo, spec, editor pane, compile button, PDF preview, auto-compile on save with inline errors, local folder open/save.
- **Week 2 (Differentiator):** Pandoc `.docx` export, 5-paper regression suite, IEEE / Springer / Thesis template picker, [docs/known-conversion-limits.md](docs/known-conversion-limits.md), demo GIF.

## License

[MIT](LICENSE)
