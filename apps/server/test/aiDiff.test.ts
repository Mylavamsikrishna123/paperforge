import assert from "node:assert/strict";
import test from "node:test";
import {
  applyDiffDecisions,
  buildAiEditPrompt,
  computeLineDiffHunks,
  extractAiReplacementText,
  extractBibKeys,
  findUnknownCitations,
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
