import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  alignDocxChangesToTexFiles,
  applyDocxHunksToTex,
  parseDocxXmlTrackChanges,
} from "../src/docxImport.ts";
import { createPaperForgeServer } from "../src/server.ts";
import { encodeZip } from "../src/zip.ts";

const SAMPLE_DOC_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t>Our model achieves </w:t></w:r>
      <w:del w:id="1" w:author="Advisor" w:date="2026-12-30T10:00:00Z"><w:r><w:delText>good</w:delText></w:r></w:del>
      <w:ins w:id="2" w:author="Advisor" w:date="2026-12-30T10:01:00Z"><w:r><w:t>state-of-the-art</w:t></w:r></w:ins>
      <w:r><w:t> accuracy on </w:t></w:r>
      <w:commentRangeStart w:id="10"/>
      <w:r><w:t>all benchmarks</w:t></w:r>
      <w:commentRangeEnd w:id="10"/>
      <w:r><w:t>.</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>We evaluate on </w:t></w:r>
      <w:ins w:id="3" w:author="Coauthor" w:date="2026-12-30T10:02:00Z"><w:r><w:t>three public </w:t></w:r></w:ins>
      <w:r><w:t>datasets in Section 4.</w:t></w:r>
    </w:p>
  </w:body>
</w:document>`;

const SAMPLE_COMMENTS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="10" w:author="Advisor" w:date="2026-12-30T10:05:00Z">
    <w:p><w:r><w:t>Please list the exact dataset splits here.</w:t></w:r></w:p>
  </w:comment>
</w:comments>`;

test("parseDocxXmlTrackChanges, alignDocxChangesToTexFiles, and applyDocxHunksToTex align and patch cleanly", () => {
  const parsed = parseDocxXmlTrackChanges(SAMPLE_DOC_XML, SAMPLE_COMMENTS_XML);
  assert.equal(parsed.changes.length, 2);
  assert.equal(parsed.changes[0].kind, "replace");
  assert.equal(parsed.changes[0].oldText, "good");
  assert.equal(parsed.changes[0].newText, "state-of-the-art");
  assert.equal(parsed.changes[1].kind, "insert");
  assert.equal(parsed.changes[1].newText, "three public ");
  assert.equal(parsed.comments.length, 1);
  assert.equal(parsed.comments[0].anchorText, "all benchmarks");
  assert.equal(parsed.comments[0].text, "Please list the exact dataset splits here.");

  const texSource = [
    "\\section{Results}",
    "Our model achieves good accuracy on all benchmarks \\cite{smith2025}.",
    "We evaluate on datasets in Section 4.",
  ].join("\n");

  const analysis = alignDocxChangesToTexFiles([{ path: "main.tex", content: texSource }], parsed);
  assert.equal(analysis.matched.length, 2);
  assert.equal(analysis.unmatched.length, 0);

  const patched = applyDocxHunksToTex(texSource, analysis.matched);
  assert.ok(patched.includes("Our model achieves state-of-the-art accuracy on all benchmarks \\cite{smith2025}."));
  assert.ok(patched.includes("We evaluate on three public datasets in Section 4."));
});

test("POST /api/import-docx analyzes uploaded .docx and protects LaTeX citations from edits", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-docx-imp-"));
  try {
    await fs.writeFile(
      path.join(ws, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nOur model achieves good accuracy on all benchmarks \\cite{smith2025}.\nWe evaluate on datasets in Section 4.\n\\end{document}\n",
      "utf8"
    );

    const docxZip = encodeZip([
      { name: "word/document.xml", data: Buffer.from(SAMPLE_DOC_XML, "utf8") },
      { name: "word/comments.xml", data: Buffer.from(SAMPLE_COMMENTS_XML, "utf8") },
    ]);

    const srv = createPaperForgeServer({ projectRoot: ws });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address();
    assert(addr && typeof addr === "object");
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/import-docx`, {
        method: "POST",
        headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
        body: new Uint8Array(docxZip),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        ok: boolean;
        matched: Array<{ file: string; kind: string; newText: string }>;
        comments: Array<{ text: string }>;
      };
      assert.equal(data.ok, true);
      assert.equal(data.matched.length, 2);
      assert.equal(data.comments[0].text, "Please list the exact dataset splits here.");
    } finally {
      await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
    }
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
