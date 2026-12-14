# Visual Mode Specification & Round-Trip Test Plan (Week 11)

> **Checkpoint rule:** Round-trip fidelity is the gating criterion for Visual mode. Switching **LaTeX → Visual → LaTeX** must produce zero unintended diffs on untouched regions of a manuscript before Visual mode ships in Week 12+.

## 1. Design Principle: Lossless Concrete Syntax Wrapper (`CST + Dirty Nodes`)

Instead of discarding whitespace, comments, custom macros, or preamble configuration through a destructive AST:

1. A `.tex` source file is split into:
   - `preamble` (everything up to and including `\begin{document}`, preserved verbatim)
   - `body` (sequence of typed `VisualBlockNode` items preserving `leadingTrivia`)
   - `postamble` (`\end{document}` and anything after it, preserved verbatim — or empty for `\input` sub-files lacking `\begin{document}`)
2. Every `VisualBlockNode` stores its exact original slice (`rawSource`) plus `dirty: boolean` (initially `false`).
3. **Serialization invariant:**
   - **Untouched blocks (`dirty === false`):** emit `leadingTrivia + rawSource` unchanged -> **byte-for-byte lossless** across all real-world TeX files.
   - **Edited blocks (`dirty === true`):** serialize cleanly from structured Visual fields while preserving original macro preferences (`\textit` vs `\emph`, `\citep` vs `\cite`, `equation` vs `align`, `booktabs` vs `\hline`, etc.). Sibling untouched blocks remain byte-for-byte identical.

## 2. Supported LaTeX Subset vs. Raw Fallback

| Visual Element | Supported LaTeX Constructs | Notes / Fallback Boundary |
|---|---|---|
| **Sections** | `\section`, `\subsection`, `\subsubsection` (including optional `*` starred form and trailing `\label{...}`) | Commands with optional short titles (`\section[Short]{Long}`) keep structured title or fall back to `rawBlock` cleanly |
| **Paragraphs** | Prose blocks separated by blank lines or block boundaries | Preserve `\par` / `~` non-breaking ties cleanly |
| **Inline Marks & Atoms** | `\textbf{...}`, `\textit{...}`, `\emph{...}`, `\texttt{...}`, inline math (`$...$`, `\(...\)`), `\cite`/`\citep`/`\citet` (+ optional args), `\ref`/`\eqref`/`\autoref`/`\cref` | Unknown inline macros (`\IEEEauthorrefmark{...}`, `\footnote{...}`) stay as inline `rawInline` chips |
| **Lists** | `\begin{itemize}` and `\begin{enumerate}` with `\item` children | Nested lists or custom key-value list options fall back cleanly |
| **Display Equations** | `\begin{equation}`, `equation*`, `align`, `align*`, `\[...\]`, `$$...$$` (preserving `\label{...}`) | Live KaTeX/MathJax preview in Week 13 |
| **Figures** | `\begin{figure}[...]...\end{figure}` extracting `\includegraphics[opts]{path}`, `\caption{...}`, `\label{...}` | Complex figures (e.g. `tikzpicture`, subfigures) preserve `rawBody` / edit as raw LaTeX inside the figure card |
| **Tables** | `\begin{table}[...]...\end{table}` with `\caption`, `\label`, `\begin{tabular}{cols}` (`\toprule`/`\midrule`/`\bottomrule` or `\hline`) | Unsupported column wrappers (`\resizebox`, nested `multicol`) stay editable via `rawBody` |
| **Raw LaTeX Fallback** | Any unsupported command/environment (`\maketitle`, `\bibliography`, `\bibliographystyle`, `\begin{IEEEkeywords}`, `\input{...}`, custom macros, `%` comment blocks) | Rendered as a monospace **Raw LaTeX Block** card (`rawBlock`), always preserved verbatim unless explicitly edited |

## 3. Document Model Contract (`apps/web/src/visualDoc.ts`)

- `VisualDocument`:
  - `hasDocumentEnv: boolean`
  - `preamble: string`
  - `blocks: VisualBlockNode[]`
  - `trailingTrivia: string`
  - `postamble: string`
- `VisualBlockNode` union (`id`, `leadingTrivia`, `rawSource`, `dirty`):
  - `SectionBlockNode` (`level: 1 | 2 | 3`, `starred`, `inlines`, `label`)
  - `ParagraphBlockNode` (`inlines: VisualInlineNode[]`)
  - `ListBlockNode` (`ordered: boolean`, `items: VisualInlineNode[][]`)
  - `EquationBlockNode` (`env`, `latex`, `label`)
  - `FigureBlockNode` (`placement`, `imagePath`, `widthSpec`, `caption`, `label`, `rawBody`)
  - `TableBlockNode` (`placement`, `caption`, `label`, `colSpec`, `booktabs`, `headers`, `rows`, `rawBody`)
  - `RawBlockNode` (`raw: string`)

## 4. Round-Trip Test Plan (Checkpoint Gating Week 12 Launch)

Every test must pass before Visual mode is exposed in the UI:

1. **Zero-Diff Untouched Round-Trip (All 5 Regression Papers + 4 Templates):**
   - `serializeVisualToLatex(parseLatexToVisual(tex)) === tex` with **0 byte difference** across:
     - `fixtures/papers/01-ieee-systems/main.tex` (same-line `\section`, `~` ties, `IEEEkeywords`)
     - `fixtures/papers/02-ml-math/main.tex`
     - `fixtures/papers/03-springer-lncs/main.tex`
     - `fixtures/papers/04-thesis-chapters/main.tex` + `chapters/*.tex` (`hasDocumentEnv: false`)
     - `fixtures/papers/05-tabular-tikz-limits/main.tex` (`booktabs` table + `tikzpicture` figure)
     - All files under `templates/{article,ieee,springer,thesis}/`
2. **Subset Semantic Coverage & Structural Checks:**
   - Assert AST node counts and extracted fields for sections, starred sections, paragraphs, bold/italic/code marks, `$...$`/`\(...\)`, `\cite`/`\citep`, `\ref`/`\eqref`, itemized & enumerated lists, equations, figures, tables, and raw fallback blocks.
3. **Localized Dirty Serialization (Isolation Check):**
   - Editing one paragraph or section or equation (`dirty: true`) updates only that node cleanly (e.g., preserves `\emph` vs `\textit` and `~` spacing) while all surrounding blocks, comments, and preamble remain byte-for-byte identical.
4. **Canonical AST Re-Parse Stability:**
   - Re-parsing a modified serialized output produces the exact expected AST node list (`parse(serialize(edit(parse(tex))))`).
5. **Escapes, Nested Braces, and Comments Safety:**
   - Escaped braces `\{`, `\}`, escaped math `\$`, inline `% comments`, and nested `\textbf{\textit{...}}` do not corrupt block boundaries.
6. **End-to-End Compile Check (Week 12):**
   - Tiptap/ProseMirror visual edits on each of the 5 test papers compile cleanly with `tectonic` with zero regressions.
