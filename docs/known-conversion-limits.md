# Known LaTeX -> `.docx` Conversion Limits

PaperForge delegates `.docx` conversion to **Pandoc** (`pandoc -f latex -t docx --citeproc`) rather than re-implementing a partial Word writer. Based on the 5 regression papers in [fixtures/papers/](../fixtures/papers/), expect the following boundaries:

| Feature | Fixture Case | Observed `.docx` Behavior | Recommended Workaround |
|---|---|---|---|
| **IEEEtran / LLNCS Class Macros** | `01-ieee-systems`, `03-springer-lncs` | `\IEEEauthorblockN`, `\IEEEauthorblockA`, `\IEEEkeywords`, and `\institute` may flatten into plain paragraphs or omit multi-column grid styling. | Keep Pandoc `.docx` for collaborator prose review; rely on Tectonic PDF for final publisher layout. |
| **Aligned Equations & AMS Math** | `02-ml-math` | Standard equations (`\begin{equation}`, `\begin{align}`) convert to native Word OMML (`<m:oMath>`), though custom user `\newcommand` operators can remain unexpanded. | Expand or avoid non-standard math macros in source `.tex`. |
| **Split Chapter Files (`\input`)** | `04-thesis-chapters` | Pandoc resolves relative `\input` paths only when executed with the project root as `cwd` and `--resource-path`. | Always compile/export from the project root directory. |
| **Booktabs Tables** | `05-tabular-tikz-limits` | Column widths and `\toprule`/`\midrule`/`\bottomrule` spacing map to standard Word tables without exact LaTeX column spec ratios (`p{3cm}`). | Adjust final table widths inside Word if submitting `.docx` directly. |
| **Inline TikZ / PSTricks Graphics** | `05-tabular-tikz-limits` | Raw `\begin{tikzpicture}` blocks cannot be rasterized directly by Pandoc into `.docx` images and are dropped or rendered as raw text. | Pre-compile TikZ diagrams to `.png` or `.svg` via Tectonic/`dvisvgm` and include via `\includegraphics{}`. |
