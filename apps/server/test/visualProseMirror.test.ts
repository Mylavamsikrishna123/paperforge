import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { toggleMark } from "prosemirror-commands";
import { EditorState, TextSelection } from "prosemirror-state";
import { compileLatexProject, probeBinary } from "../src/compiler.ts";
import { latexToProseMirror, proseMirrorToLatex, visualSchema } from "../../web/src/visualProseMirror.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

async function collectTex(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await collectTex(full)));
    else if (e.isFile() && e.name.endsWith(".tex")) out.push(full);
  }
  return out.sort();
}

test("Switching LaTeX -> ProseMirror Visual -> LaTeX produces zero unintended diffs across all 5 test papers", async () => {
  const files = await collectTex(path.join(REPO_ROOT, "fixtures", "papers"));
  assert(files.length >= 5);

  for (const file of files) {
    const original = await fs.readFile(file, "utf8");
    const { visualDoc, pmDoc } = latexToProseMirror(original);
    const roundTripped = proseMirrorToLatex(pmDoc, visualDoc);
    assert.equal(roundTripped, original, `ProseMirror round-trip altered ${path.relative(REPO_ROOT, file)}`);
  }
});

test("ProseMirror transactions edit targeted paragraphs/marks cleanly without disturbing sibling LaTeX blocks", async (t) => {
  const sample = [
    "\\documentclass{article}",
    "\\begin{document}",
    "",
    "\\section{Introduction}\\label{sec:intro}",
    "",
    "Original opening text.",
    "",
    "\\begin{equation}\\label{eq:one}",
    "  a + b = c",
    "\\end{equation}",
    "",
    "\\end{document}",
  ].join("\n");

  const { visualDoc, pmDoc } = latexToProseMirror(sample);
  let state = EditorState.create({ doc: pmDoc, schema: visualSchema });

  // Locate paragraph node ("Original opening text.")
  let paraPos = -1;
  let paraLen = 0;
  state.doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.textContent.includes("Original")) {
      paraPos = pos;
      paraLen = node.textContent.length;
      return false;
    }
    return true;
  });
  assert(paraPos >= 0);

  // Select word "Original" inside ProseMirror and apply bold mark + append text
  const startText = paraPos + 1;
  state = state.apply(
    state.tr.setSelection(TextSelection.create(state.doc, startText, startText + "Original".length))
  );
  toggleMark(visualSchema.marks.bold)(state, (tr) => {
    state = state.apply(tr);
  });
  state = state.apply(state.tr.insertText(" verified", startText + paraLen));

  const nextTex = proseMirrorToLatex(state.doc, visualDoc);
  assert(nextTex.includes("\\textbf{Original} opening text. verified"));
  assert(nextTex.includes("\\section{Introduction}\\label{sec:intro}"));
  assert(nextTex.includes("\\begin{equation}\\label{eq:one}\n  a + b = c\n\\end{equation}"));

  // Verify the ProseMirror-serialized document still compiles cleanly via Tectonic
  const tec = await probeBinary("tectonic");
  if (!tec.available) {
    t.diagnostic("tectonic unavailable; skipping live compile");
    return;
  }
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-pm-compile-"));
  try {
    await fs.writeFile(path.join(ws, "main.tex"), nextTex, "utf8");
    const compileRes = await compileLatexProject({ projectRoot: ws, entryFile: "main.tex" });
    assert.equal(compileRes.ok, true, compileRes.log);
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Empty LaTeX document round-trips cleanly through ProseMirror", () => {
  const emptySrc = "\\documentclass{article}\n\\begin{document}\n\\end{document}";
  const { visualDoc, pmDoc } = latexToProseMirror(emptySrc);
  assert.equal(proseMirrorToLatex(pmDoc, visualDoc), emptySrc);
});
