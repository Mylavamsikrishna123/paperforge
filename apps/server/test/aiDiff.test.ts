import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileLatexProject, probeBinary } from "../src/compiler.ts";
import { createPaperForgeServer, ensureStarterProject } from "../src/server.ts";
import {
  TARGET_JOURNAL_STYLES,
  applyDiffDecisions,
  auditProjectCitations,
  buildAiEditPrompt,
  computeLineDiffHunks,
  extractAiReplacementText,
  extractBibKeys,
  extractErrorContextWindow,
  findMissingFigureAssets,
  findUnknownCitations,
  parseExplainAndFixReply,
  spliceSelectionReplacement,
} from "../../web/src/aiDiff.ts";

test("computeLineDiffHunks defaults every hunk to pending and applyDiffDecisions requires explicit accept", () => {
  const original = [
    "\\section{Intro}",
    "Very wordy sentence that repeats the same idea twice.",
    "Unchanged middle line A.",
    "Unchanged middle line B.",
    "Grammar are broken here.",
  ].join("\n");

  const proposed = [
    "\\section{Intro}",
    "Concise sentence expressing the core idea.",
    "Unchanged middle line A.",
    "Unchanged middle line B.",
    "Grammar is fixed here.",
    "Extra inserted line.",
  ].join("\n");

  const hunks = computeLineDiffHunks(original, proposed, 10, 1);
  assert.equal(hunks.length, 2);
  assert.equal(hunks[0].origStartLine, 11);
  assert.equal(hunks[0].decision, "pending");
  assert.equal(hunks[1].origStartLine, 14);
  assert.equal(hunks[1].decision, "pending");

  // Pending or rejected hunks NEVER modify the original text
  assert.equal(applyDiffDecisions(original, hunks, 10), original);

  // Accept only hunk 1, reject hunk 2
  const mixed = hunks.map((h, i) => ({
    ...h,
    decision: (i === 0 ? "accepted" : "rejected") as "accepted" | "rejected",
  }));
  const merged = applyDiffDecisions(original, mixed, 10);
  assert.equal(
    merged,
    [
      "\\section{Intro}",
      "Concise sentence expressing the core idea.",
      "Unchanged middle line A.",
      "Unchanged middle line B.",
      "Grammar are broken here.",
    ].join("\n")
  );
});

test("computeLineDiffHunks and applyDiffDecisions handle pure insertions cleanly", () => {
  const original = "Row 1\nRow 2";
  const proposed = "Row 1\nInserted Header\nRow 2\nTrailing Footer";
  const hunks = computeLineDiffHunks(original, proposed, 1);
  assert.equal(hunks.length, 2);
  assert.equal(applyDiffDecisions(original, hunks, 1), original);

  const acceptFirstOnly = hunks.map((h, i) => ({
    ...h,
    decision: (i === 0 ? "accepted" : "rejected") as "accepted" | "rejected",
  }));
  assert.equal(applyDiffDecisions(original, acceptFirstOnly, 1), "Row 1\nInserted Header\nRow 2");
});

test("extractBibKeys parses entries and findUnknownCitations flags hallucinated citations", () => {
  const bib = `
    @string{ieee = "IEEE"}
    @article{vaswani2017,
      title = {Attention Is All You Need}
    }
    @book{knuth1984,
      title = {The TeXbook}
    }
  `;
  const keys = extractBibKeys([bib]);
  assert.deepEqual(Array.from(keys).sort(), ["knuth1984", "vaswani2017"]);

  const proposedLatex =
    "Prior work \\cite{vaswani2017, inventedKey2026} and \\citep[p.~4]{knuth1984, fakeRef}.";
  assert.deepEqual(findUnknownCitations(proposedLatex, keys), ["inventedKey2026", "fakeRef"]);
});

test("buildAiEditPrompt exposes exact sent payload with BibTeX constraints and strips code fences", () => {
  const built = buildAiEditPrompt({
    instruction: "Convert to a table",
    targetText: "Model A gets 90% and Model B gets 95%.",
    filePath: "sections/results.tex",
    bibKeys: ["knuth1984"],
  });

  assert(built.systemPrompt.includes("knuth1984"));
  assert(built.exactPayloadText.includes("Convert to a table"));
  assert(built.exactPayloadText.includes("Model A gets 90% and Model B gets 95%."));

  const stripped = extractAiReplacementText("```latex\n\\begin{tabular}{lr}\nA & 90\\%\\\\\n\\end{tabular}\n```");
  assert.equal(stripped, "\\begin{tabular}{lr}\nA & 90\\%\\\\\n\\end{tabular}");
});

test("spliceSelectionReplacement updates only target slice and preserves CRLF", () => {
  const doc = "Header line\r\nOld sentence.\r\nFooter line\r\n";
  const from = doc.indexOf("Old sentence.");
  const to = from + "Old sentence.".length;
  const updated = spliceSelectionReplacement(doc, from, to, "Tighter line 1.\nTighter line 2.");
  assert.equal(updated, "Header line\r\nTighter line 1.\r\nTighter line 2.\r\nFooter line\r\n");
});

test("auditProjectCitations scans multi-file .tex against .bib and ignores comments", () => {
  const report = auditProjectCitations(
    [
      {
        file: "main.tex",
        content: "Intro \\cite{knuth1984}.\n% Commented \\cite{ignoredKey}\nUnknown \\citep{missing2026}.",
      },
      {
        file: "sections/method.tex",
        content: "Method follows \\citet{badKeyA, knuth1984}.",
      },
    ],
    ["@book{knuth1984, title={The TeXbook}}\n@article{unused2020, title={Unused}}"]
  );

  assert.deepEqual(report.knownKeys, ["knuth1984", "unused2020"]);
  assert.equal(report.totalReferences, 4);
  assert.deepEqual(report.unknownCitations, [
    { file: "main.tex", line: 3, key: "missing2026", macro: "\\citep" },
    { file: "sections/method.tex", line: 1, key: "badKeyA", macro: "\\citet" },
  ]);
  assert.deepEqual(report.unusedBibKeys, ["unused2020"]);
});

test("extractErrorContextWindow and parseExplainAndFixReply produce surgical fix without leaking explanation prose", () => {
  const brokenDoc = [
    "\\documentclass{article}",
    "\\begin{document}",
    "\\section{Intro}",
    "A broken \\unknownmacro{test}.",
    "\\end{document}",
  ].join("\n");

  const win = extractErrorContextWindow(brokenDoc, 4, 2);
  assert.equal(win.startLine, 2);
  assert.equal(win.endLine, 5);

  const parsed = parseExplainAndFixReply([
    "<explanation>\\unknownmacro is undefined in standard LaTeX; use \\textbf{test}.</explanation>",
    "<replacement>",
    "```latex",
    "\\begin{document}",
    "\\section{Intro}",
    "A fixed \\textbf{test}.",
    "\\end{document}",
    "```",
    "</replacement>",
  ].join("\n"));

  assert.equal(parsed.explanation, "\\unknownmacro is undefined in standard LaTeX; use \\textbf{test}.");
  const hunks = computeLineDiffHunks(win.text, parsed.replacement, win.startLine);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0].origStartLine, 4);
  const accepted = applyDiffDecisions(
    win.text,
    hunks.map((h) => ({ ...h, decision: "accepted" as const })),
    win.startLine
  );
  const fixedDoc = spliceSelectionReplacement(brokenDoc, win.fromOffset, win.toOffset, accepted);
  assert(fixedDoc.includes("A fixed \\textbf{test}."));
  assert(!fixedDoc.includes("<explanation>"));
});

test("findMissingFigureAssets validates \\includegraphics against project assets and builds prompt with journal guidance", () => {
  const assets = ["figures/arch.png", "plots/loss.pdf"];
  assert.deepEqual(
    findMissingFigureAssets("\\includegraphics[width=\\linewidth]{figures/arch}\n\\includegraphics{missing_fig.png}", assets),
    ["missing_fig.png"]
  );

  const built = buildAiEditPrompt({
    presetId: "journal-style",
    instruction: "Rewrite for IEEE style",
    targetText: "We ran tests.",
    filePath: "main.tex",
    bibKeys: ["knuth1984"],
    projectAssets: assets,
    journalGuidance: TARGET_JOURNAL_STYLES[0].guidance,
  });
  assert(built.systemPrompt.includes("IEEE"));
  assert(built.systemPrompt.includes("figures/arch.png"));
  assert(built.systemPrompt.includes("knuth1984"));
});

test("GET /api/project/files returns image assets and accepted Week 10 figure/table/fix edits compile cleanly", async (t) => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-week10-"));
  const srv = createPaperForgeServer({ projectRoot: ws });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  assert(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    await ensureStarterProject(ws);
    await fs.mkdir(path.join(ws, "figures"), { recursive: true });
    await fs.writeFile(path.join(ws, "figures", "pipeline.png"), Buffer.from([137, 80, 78, 71]));

    const filesRes = await fetch(`${base}/api/project/files`);
    assert.equal(filesRes.status, 200);
    const listing = (await filesRes.json()) as { files: string[]; assets?: string[] };
    assert(listing.assets?.includes("figures/pipeline.png"));

    const tec = await probeBinary("tectonic");
    if (!tec.available) {
      t.diagnostic("tectonic binary not available; skipping compile check");
      return;
    }

    const validTex = [
      "\\documentclass{article}",
      "\\begin{document}",
      "\\section{Results}",
      "See Table~\\ref{tab:res} and Figure~\\ref{fig:arch}.",
      "\\begin{table}[h]\\centering\\caption{Summary}\\label{tab:res}\\begin{tabular}{lr}\\hline Model & Score\\\\\\hline A & 0.91\\\\\\hline\\end{tabular}\\end{table}",
      "\\begin{figure}[h]\\centering\\fbox{\\parbox{0.6\\linewidth}{Placeholder diagram}}\\caption{System}\\label{fig:arch}\\end{figure}",
      "\\end{document}",
    ].join("\n");
    await fs.writeFile(path.join(ws, "check_compile.tex"), validTex, "utf8");

    const compileOut = await compileLatexProject({ projectRoot: ws, entryFile: "check_compile.tex" });
    assert.equal(compileOut.ok, true, compileOut.log);
  } finally {
    await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
