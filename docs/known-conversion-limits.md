# Known LaTeX -> `.docx` Conversion Limits

PaperForge converts LaTeX manuscripts via **Pandoc** (`pandoc -f latex -t docx --citeproc`) backed by the LaTeX preprocessor in [docxPrep.ts](../apps/server/src/docxPrep.ts) and [templates/reference.docx](../templates/reference.docx).

For the full, current conversion and security limits table (equations, `booktabs`/`tabularx`, cross-references, figures, ZIP bounds, and compiler sandboxing), see **[docs/known-limits.md](./known-limits.md)**.
