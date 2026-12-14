import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  parseInlineLatex,
  parseLatexToVisual,
  serializeInlineLatex,
  serializeVisualToLatex,
  updateVisualBlock,
} from "../../web/src/visualDoc.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

async function walkTexFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkTexFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".tex")) {
      results.push(full);
    }
  }
  return results.sort();
}

test("Lossless LaTeX -> Visual -> LaTeX round-trip produces zero byte diffs across all 5 test papers and 4 templates", async () => {
  const paperTexFiles = await walkTexFiles(path.join(REPO_ROOT, "fixtures", "papers"));
  const templateTexFiles = await walkTexFiles(path.join(REPO_ROOT, "templates"));
  const allTex = [...paperTexFiles, ...templateTexFiles];
  assert(allTex.length >= 9, `Expected >= 9 regression & template .tex files, found ${allTex.length}`);

  for (const filePath of allTex) {
    const original = await fs.readFile(filePath, "utf8");
    const visual = parseLatexToVisual(original);
    const roundTripped = serializeVisualToLatex(visual);
    assert.equal(roundTripped, original, `Unexpected round-trip diff in ${path.relative(REPO_ROOT, filePath)}`);
  }
});

test("parseLatexToVisual extracts structured AST for sections, lists, equations, figures, tables, citations, and raw fallbacks", async () => {
  const ieeePath = path.join(REPO_ROOT, "fixtures", "papers", "01-ieee-systems", "main.tex");
  const ieeeSrc = await fs.readFile(ieeePath, "utf8");
  const ieeeDoc = parseLatexToVisual(ieeeSrc);
  assert.equal(ieeeDoc.hasDocumentEnv, true);

  const sectionTitles = ieeeDoc.blocks
    .filter((b) => b.type === "section")
    .map((b) => serializeInlineLatex(b.inlines));
  assert.deepEqual(sectionTitles, ["Introduction", "Conclusion"]);

  const introPara = ieeeDoc.blocks.find((b) => b.type === "paragraph");
  assert(introPara && introPara.type === "paragraph");
  assert(introPara.inlines.some((n) => n.type === "cite" && n.keys.includes("krishna2026")));

  const tikzPath = path.join(REPO_ROOT, "fixtures", "papers", "05-tabular-tikz-limits", "main.tex");
  const tikzDoc = parseLatexToVisual(await fs.readFile(tikzPath, "utf8"));
  const tableBlk = tikzDoc.blocks.find((b) => b.type === "table");
  assert(tableBlk && tableBlk.type === "table");
  assert.equal(tableBlk.booktabs, true);
  assert.deepEqual(tableBlk.headers, ["Engine", "Compile (ms)", "Notes"]);
  assert.equal(tableBlk.rows.length, 2);

  const figureBlk = tikzDoc.blocks.find((b) => b.type === "figure");
  assert(figureBlk && figureBlk.type === "figure");
  assert(figureBlk.rawBody !== null && figureBlk.rawBody.includes("\\begin{tikzpicture}"));
});

test("Full subset parses and re-serializes cleanly under forceReserialize including nested marks, math, lists, and escapes", () => {
  const sample = [
    "\\documentclass{article}",
    "\\begin{document}",
    "",
    "\\section*{Methods}\\label{sec:methods}",
    "",
    "We optimize \\textbf{\\textit{strict} loss} $L(\\theta) = 0$ (see \\eqref{eq:loss} and \\citep[p.~2]{knuth1984}) costing \\$10\\% \\{escaped\\}.",
    "",
    "\\begin{enumerate}",
    "  \\item First \\emph{step} with \\texttt{code}.",
    "  \\item Second step with \\(x > 0\\).",
    "\\end{enumerate}",
    "",
    "\\begin{equation}",
    "  \\label{eq:loss}",
    "  y = ax + b",
    "\\end{equation}",
    "",
    "\\begin{figure}[t]",
    "  \\centering",
    "  \\includegraphics[width=0.8\\linewidth]{figures/arch.png}",
    "  \\caption{Architecture}",
    "  \\label{fig:arch}",
    "\\end{figure}",
    "",
    "\\end{document}",
  ].join("\n");

  const parsed = parseLatexToVisual(sample);
  const blockTypes = parsed.blocks.map((b) => b.type);
  assert.deepEqual(blockTypes, ["section", "paragraph", "list", "equation", "figure"]);

  const sec = parsed.blocks[0];
  assert(sec.type === "section");
  assert.equal(sec.starred, true);
  assert.equal(sec.label, "sec:methods");

  const para = parsed.blocks[1];
  assert(para.type === "paragraph");
  assert(para.inlines.some((n) => n.type === "bold"));
  assert(para.inlines.some((n) => n.type === "inlineMath" && n.delimiter === "$"));
  assert(para.inlines.some((n) => n.type === "ref" && n.macro === "eqref" && n.key === "eq:loss"));
  assert(para.inlines.some((n) => n.type === "cite" && n.macro === "citep" && n.optArgs[0] === "p.~2"));

  const list = parsed.blocks[2];
  assert(list.type === "list");
  assert.equal(list.ordered, true);
  assert.equal(list.items.length, 2);
  assert(list.items[0].some((n) => n.type === "italic" && n.macro === "emph"));

  // Force clean re-serialization across all supported nodes and verify re-parse equivalence
  const reserialized = serializeVisualToLatex(parsed, { forceReserialize: true });
  const reparsed = parseLatexToVisual(reserialized);
  assert.deepEqual(
    reparsed.blocks.map((b) => b.type),
    blockTypes
  );
  assert.equal(serializeInlineLatex(parseInlineLatex("Hi \\emph{world} $x$")), "Hi \\emph{world} $x$");
});

test("updateVisualBlock modifies only the edited block while keeping sibling blocks byte-identical", async () => {
  const ieeePath = path.join(REPO_ROOT, "fixtures", "papers", "01-ieee-systems", "main.tex");
  const original = await fs.readFile(ieeePath, "utf8");
  const doc = parseLatexToVisual(original);

  const targetPara = doc.blocks.find((b) => b.type === "paragraph");
  assert(targetPara && targetPara.type === "paragraph");

  const editedDoc = updateVisualBlock(doc, targetPara.id, (blk) => {
    assert(blk.type === "paragraph");
    return {
      ...blk,
      inlines: parseInlineLatex("Updated calibration finding~\\cite{krishna2026}."),
    };
  });

  const result = serializeVisualToLatex(editedDoc);
  assert(result.includes("\\section{Introduction}Updated calibration finding~\\cite{krishna2026}.\\section{Conclusion}Threshold tuning mitigates skew."));
  assert(result.includes("\\begin{IEEEkeywords}calibration, missingness, robustness\\end{IEEEkeywords}"));
});
