# Launch Playbook & Week 7 Interview Script

## Pre-Launch Verification Checklist (Dec 25–27)

- [x] `npm run build` and `npm test` green (`63/63` tests)
- [x] Live browser UI & responsive verification (`1440x900` desktop + `100x shots` 6-viewport matrix `0` broken)
- [x] Run `docker compose up --build` cleanly on a host with Docker installed and verify `http://127.0.0.1:4311`
- [x] Seed GitHub Issues with the 10 `good first issue` starters in [good-first-issues.md](./good-first-issues.md)
- [x] Push `main` and release tags (`v0.2.0`, `v0.2.1`) to GitHub and publish GitHub Release notes from [CHANGELOG.md](../CHANGELOG.md)

---

## Launch Post Drafts (Week 5: Dec 28 – Jan 3)

### Show HN

**Title:** `Show HN: PaperForge – Local-first LaTeX editor with Word export, Visual mode, and Prism .zip import`

**Body:**
> Hi HN, I built PaperForge (MIT) for researchers who want their papers stored as plain local `.tex`/`.bib` files on disk with Git, instead of locked inside a cloud editor—especially with Prism shutting down Jan 1.
>
> Key pieces:
> - **Instant Prism/Overleaf migration:** Import a project `.zip`, compile locally via **Tectonic** with `1.5s` single-flight auto-compile, red gutter errors, and bidirectional PDF **SyncTeX**.
> - **Word (`.docx`) round-trip:** Exports cleaner drafts for non-LaTeX coauthors through **Pandoc** (turning multi-line `align` blocks into native Word OMML equations, normalizing `booktabs`/`tabularx`, and embedding local images).
> - **Optional WYSIWYG Visual Mode:** Powered by ProseMirror + live KaTeX previews, drag-and-drop figures, and a `.bib` citation picker—using a dirty-tracked syntax wrapper so untouched blocks stay byte-for-byte unchanged when switching `LaTeX -> Visual -> LaTeX`.
> - **BYOK Diff AI & Collaboration:** Bring your own Claude/OpenAI/Gemini key (stays in browser `localStorage`) or local Ollama with explicit per-hunk diffs and `.bib` citation checks, plus Git-synced line comments and an optional self-hostable Yjs WebSocket sync server.
>
> Quick start: `docker compose up --build` or `npm install && npm run build && npm start`.
> GitHub: https://github.com/Mylavamsikrishna123/paperforge
>
> Feedback, bug reports, and tricky `.tex` files for the conversion suite are very welcome!

### r/LaTeX / Academic Communities

**Title:** `Built an open-source, local-first alternative to cloud LaTeX editors (Tectonic + SyncTeX + clean .docx export + Visual mode)`

**Body:**
> With Prism shutting down on Jan 1, I put together **PaperForge** (MIT license), a local-first workspace that runs on Windows/macOS/Linux or via `docker compose up`.
>
> Everything lives as plain `.tex`, `.bib`, and image files in a local folder under Git. Highlights:
> - Import an Overleaf or Prism `.zip` export directly
> - Single-flight Tectonic compilation with clickable diagnostics and bidirectional SyncTeX
> - Clean Word (`.docx`) export via Pandoc (`align` -> native Word math, `booktabs`/`tabularx` cleanup)
> - Visual mode toggle (ProseMirror + KaTeX + figure drop + `.bib` picker) that keeps untouched LaTeX untouched
> - Optional BYOK AI assistant (Claude/OpenAI/Gemini/Ollama) with per-hunk diffs + citation guard against `.bib`
>
> GitHub: https://github.com/Mylavamsikrishna123/paperforge
>
> Would love to hear what breaks on real manuscripts so I can prioritize fixes in Week 6.

### Blog / Social (Dev.to, Hashnode, LinkedIn, `#AcademicSky`)

**Title:** `PaperForge: A local-first LaTeX studio with Tectonic, SyncTeX, Word export, and Visual mode`

**Body:**
> I built **PaperForge** (MIT), an open-source, local-first alternative to cloud LaTeX editors where your `.tex`, `.bib`, and figure files stay in a plain folder under Git.
>
> - Instant Prism/Overleaf `.zip` import and `1.5s` auto-compile via Tectonic
> - Bidirectional PDF SyncTeX and red gutter diagnostics
> - Word (`.docx`) export via Pandoc (`align` -> native Word math, `booktabs`/`tabularx` cleanup)
> - Optional ProseMirror Visual mode with KaTeX math, drag-and-drop figures, and `.bib` citation picker
> - Optional BYOK AI diff edits (Claude, OpenAI, Gemini, Ollama) plus Git comments and Yjs live sync
>
> Try it via Docker (`docker compose up --build`) or Node 22+: https://github.com/Mylavamsikrishna123/paperforge

---

## Week 7 User Interview Script (5–10 Users)

Use these 5 prompts with Prism/Overleaf migrants and log answers in [user-feedback.md](./user-feedback.md):

1. **"Which manuscript or `.zip` did you try first, and how did you install PaperForge?"** (Docker vs Windows script vs source)
2. **"Where did you first wait, hesitate, or hit an error?"** (Tectonic package fetch, `.cls` files, Visual mode, `.docx` formatting)
3. **"Did switching between LaTeX and Visual mode ever change formatting you wanted left alone?"**
4. **"If you exported `.docx` or shared with a coauthor, what needed manual fixing in Word?"**
5. **"What single gap would make you switch back to Overleaf/VS Code today?"**
