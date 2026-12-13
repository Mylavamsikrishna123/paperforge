# Starter Backlog (`good first issue`)

Below are 10 scoped starter issues labelled `good first issue` ready for newcomers to pick up or file on GitHub. Each includes exact file pointers and acceptance criteria.

---

1. **`[good first issue]` Add dark mode CSS variables toggle in UI**
   - **Files:** `apps/web/src/App.tsx`, `apps/web/src/styles.css`, `apps/web/src/components/LatexEditor.tsx`
   - **Scope:** Add a light/dark theme toggle button persisted in `localStorage` and tune CodeMirror highlight styles cleanly.
   - **Done when:** Theme persists across reloads with accessible contrast on toolbar pills, FileTree, and Error Panel.

2. **`[good first issue]` Persist PDF zoom level and page number per workspace**
   - **Files:** `apps/web/src/components/PdfViewer.tsx`
   - **Scope:** Save the user's selected zoom multiplier (`0.6x`–`2.2x`) in `localStorage` and show `Page <current> / <total>` on scroll.
   - **Done when:** Zoom setting survives page refresh and toolbar tracks the currently centered PDF page.

3. **`[good first issue]` Add folder-collapse toggles to FileTree**
   - **Files:** `apps/web/src/components/FileTree.tsx`, `apps/web/src/styles.css`
   - **Scope:** Render nested directories (such as `chapters/` or `sections/`) as collapsible folders instead of flat prefixed rows.
   - **Done when:** Clicking a folder toggles visibility of child files without affecting active selection.

4. **`[good first issue]` Support `siunitx` `S` columns and `\multirow` fallbacks in DOCX preprocessor**
   - **Files:** `apps/server/src/docxPrep.ts`, `apps/server/test/regression.test.ts`
   - **Scope:** Strip optional column formatting args (`S[table-format=2.2]`) cleanly in `normalizeTableColumns` and flatten simple `\multirow{N}{*}{val}`.
   - **Done when:** Tables using `siunitx` or `\multirow` convert into clean `<w:tbl>` tables verified by a unit test.

5. **`[good first issue]` Support `\bibliography{bib1,bib2}` multi-file BibTeX lookup for DOCX**
   - **Files:** `apps/server/src/compiler.ts`, `apps/server/test/regression.test.ts`
   - **Scope:** Update `resolveBibliographyPath` to return *all* comma-separated `.bib` files inside `stageDir` and pass multiple `--bibliography=...` args to Pandoc.
   - **Done when:** A test paper citing keys across two `.bib` files resolves both via `--citeproc`.

6. **`[good first issue]` Display word count and character count in editor footer**
   - **Files:** `apps/web/src/App.tsx`, `apps/web/src/styles.css`
   - **Scope:** Show live LaTeX prose word count (stripping common markup commands and comments) for the active `.tex` buffer.
   - **Done when:** Word count updates responsively as you type without stalling large documents.

7. **`[good first issue]` Allow dragging and dropping `.zip` files onto the workspace**
   - **Files:** `apps/web/src/App.tsx`, `apps/web/src/styles.css`
   - **Scope:** Accept `.zip` drops onto `.split-workspace` using the existing `importProjectZip` helper and display a clean drop overlay.
   - **Done when:** Dropping a Prism/Overleaf `.zip` triggers import and immediate compile.

8. **`[good first issue]` Add BibTeX citation autocomplete inside CodeMirror on `\cite{`**
   - **Files:** `apps/web/src/components/LatexEditor.tsx`, `apps/server/src/server.ts`
   - **Scope:** Parse `@article{key,` / `@book{key,` entries from workspace `.bib` files and suggest keys via `@codemirror/autocomplete` when typing `\cite{`.
   - **Done when:** Typing `\cite{k` offers matching BibTeX keys from `.bib` files in the project.

9. **`[good first issue]` Add keyboard shortcut cheat-sheet popover (`?`)**
   - **Files:** `apps/web/src/App.tsx`, `apps/web/src/styles.css`
   - **Scope:** Add a small `?` button listing `Ctrl+S` (save & compile), `Ctrl+Enter` (compile), and `Ctrl+Shift+J` (SyncTeX source -> PDF).
   - **Done when:** Popover opens cleanly via click or `Escape` to close.

10. **`[good first issue]` Add `.zip` import test coverage for duplicate filename case-insensitivity on Windows**
    - **Files:** `apps/server/src/zip.ts`, `apps/server/test/server.test.ts`
    - **Scope:** Detect and reject archives containing colliding case-variant paths (e.g. `Main.tex` and `main.tex`) cleanly with `400 ZipFormatError`.
    - **Done when:** Test asserts clean `400` rejection without leaving partial extracted files on disk.
