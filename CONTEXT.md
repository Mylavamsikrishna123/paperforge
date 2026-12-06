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
- Available locally: `node v24.18.0`, `npm 11.16.0`
- Not currently on `PATH` natively: `docker`, `tectonic`, `pandoc` (the local server must degrade cleanly with an explicit binary-missing message in `/api/health` and UI diagnostics until installed or run via Docker).
