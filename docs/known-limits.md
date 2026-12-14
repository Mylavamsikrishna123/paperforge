# Known Conversion & Platform Limits (`docs/known-limits.md`)

PaperForge handles local editing, live **Tectonic** PDF compilation, bidirectional **SyncTeX**, `.zip` project migration, Git versioning, and **Pandoc** `.docx` export. Below are the documented boundaries as of **v0.1**.

---

## 1. LaTeX -> `.docx` Export Boundaries (Pandoc)

PaperForge preprocesses common academic LaTeX constructs ([docxPrep.ts](../apps/server/src/docxPrep.ts)) and styles output via [templates/reference.docx](../templates/reference.docx) before invoking Pandoc (`--citeproc`), rather than re-implementing a custom Word engine. Evaluated across the 5 regression fixtures in [fixtures/papers/](../fixtures/papers/):

| Construct | Current PaperForge Handling | Known Remaining Limit | Recommended Workaround |
|---|---|---|---|
| **AMS Equations (`equation`, `align`, `gather`)** | Unstarred/starred `align`, `eqnarray`, and `gather` split cleanly into native Word OMML (`<m:oMath>`) blocks without `&amp;` artifacts; `\eqref` resolves to `(N)`. | Custom user `\newcommand` operators or deeply nested `\begin{subequations}` may remain unexpanded or unnumbered in Word. | Prefer standard `amsmath` environments and avoid complex custom math macros when targeting Word reviewers. |
| **`booktabs` & `tabularx` Tables** | Unwraps `\resizebox` / `\adjustbox`, maps `\newcolumntype` specs and `X` columns to `tabular`, normalizes `\toprule[...]`/`\cmidrule`, and applies horizontal academic rules in [reference.docx](../templates/reference.docx). | Exact column-width ratios (`p{3cm}`), `\multirow`, nested sub-tables, and colored `\rowcolor` cells are flattened to uniform Word columns. | Adjust column widths inside Word if distributing final `.docx` tables externally. |
| **Multi-file Projects (`\input`, `\include`)** | Flattened recursively inside the isolated staging temp folder prior to Pandoc execution. | Deeply nested programmatic `\input{\var}` paths built via TeX macros are skipped cleanly rather than evaluated. | Use literal relative file paths in `\input{sections/foo}`. |
| **Figures & Captions** | Local `.png`/`.jpg`/`.jpeg`/`.gif`/`.webp` figures (with or without extension) embed into `word/media/`, and missing caption prefixes normalize to `Figure N:` / `Table N:`. | Inline `\begin{tikzpicture}` blocks and vector-only `.pdf`/`.eps` figure files cannot be natively rasterized without an external rasterizer and are replaced with italicized placeholder notes referencing the PDF preview. | Export diagrams as `.png` (300 DPI) alongside `.pdf` if reviewers require embedded figures in `.docx`. |
| **Publisher Classes (`IEEEtran`, `llncs`)** | Extracts `\IEEEauthorblockN`, `\IEEEauthorblockA`, `IEEEkeywords`, `\institute`, and `\keywords{... \and ...}` into clean paragraphs/headings. | Two-column layout, IEEE running headers, and conference copyright footers do not mirror publisher PDF pagination inside Word. | Use `.docx` for collaborator prose review; submit the **Tectonic** PDF for camera-ready layout. |

See also [known-conversion-limits.md](./known-conversion-limits.md) for the historical 5-paper baseline notes.

---

## 2. Compiler & Security Boundaries

- **Shell escape (`\write18`) disabled:** Tectonic runs with `--untrusted` and [compiler.ts](../apps/server/src/compiler.ts) rejects `\write18` in preflight scanning. Packages requiring `--shell-escape` (e.g., `minted` Python Pygments runs) will intentionally fail safely.
- **Host path confinement:** `\input{/abs/path}`, `\openin`, `../` traversal, NTFS ADS (`:`), and symlink escapes outside the workspace root are rejected (`422` / `403`).
- **Compile limits:** Isolated temp-directory staging caps project inputs at **50 MB**, compiled PDFs at **50 MB**, and execution time at **60 seconds** (`MAX_COMPILE_TIMEOUT_MS`).
- **ZIP archive bounds:** Imports are capped at **25 MB** compressed, **50 MB** uncompressed, and **250 entries**; ZIP64 and encrypted archives are rejected cleanly.
- **First-run package fetches:** Tectonic requires internet access on the *first* compile of a newly referenced CTAN package (`relay.fullyjustified.net`). Subsequent compiles reuse the local Tectonic cache (`~/.cache/Tectonic` on Linux/Docker, `%LOCALAPPDATA%\Tectonic` on Windows).

---

## 3. Visual Mode, AI Assistant & Collaboration Boundaries

- **Visual Mode subset:** Supports `\section`/`\subsection`/`\subsubsection`, paragraphs, `\textbf`/`\textit`/`\emph`/`\texttt`, inline/display math (`KaTeX`), `itemize`/`enumerate`, figures, simple `tabular`/`booktabs` tables, citations, and cross-references. Complex environments (`\begin{tikzpicture}`, `IEEEkeywords`, custom macros, preamble, `.bib` files) remain intact as **Raw LaTeX Blocks** ([visual-mode-spec.md](./visual-mode-spec.md)).
- **BYOK AI keys & browser CORS:** Cloud API keys stay strictly in browser `localStorage` and are sent directly to Anthropic/OpenAI/Gemini (never to PaperForge's backend). Keyless local Ollama falls back through `/api/ai/ollama/*` (restricted to `127.0.0.1` / `localhost`).
- **Yjs live sync state:** The Yjs WebSocket sync server holds ephemeral in-memory CRDT room state only (`4 MB` max frame size); collaborators still save and compile `.tex` files locally and should front public deployments with TLS (`wss://`) and `SYNC_TOKEN` ([self-hosting-sync.md](./self-hosting-sync.md)).
