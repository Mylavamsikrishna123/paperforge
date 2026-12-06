# Known LaTeX -> `.docx` Conversion Limits

Because PaperForge delegates `.docx` conversion to **Pandoc**, academic manuscripts may encounter the following expected limitations:

1. **Custom Macros & Class Files:** Complex custom `\newcommand` / `\def` definitions or journal-specific `.cls` styling (e.g., `IEEEtran`, `llncs`) do not translate one-to-one into Word styles. Standard semantic LaTeX (`\section`, `\cite`, `\ref`, `\begin{equation}`, `tabular`) converts cleanly.
2. **TikZ / Vector Diagrams:** Embedded `\begin{tikzpicture}` figures are not rasterized automatically inside Word unless pre-rendered to `.png`/`.svg` images first.
3. **Multi-Column & Floating Layout:** Fine-grained LaTeX float placement (`[htbp]`), `figure*` two-column spans, and custom page geometry are approximated in linear Word flow.
4. **Cross-References & Numbering:** Pandoc converts standard `\cite` cleanly with `--citeproc`, whereas custom cross-reference packages (`cleveref`, custom counters) may need manual Word field checks before final journal submission.

*(This document will be expanded with real findings from the 5-paper regression suite in Week 2.)*
