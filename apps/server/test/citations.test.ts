import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  appendBibEntry,
  formatArxivBibtex,
  hasBibKey,
  parseArxivId,
  parseDoi,
  sanitizeBibKey,
} from "../src/citations.ts";
import { createPaperForgeServer } from "../src/server.ts";

test("parseDoi, parseArxivId, sanitizeBibKey, and formatArxivBibtex handle standard academic identifiers", () => {
  assert.equal(parseDoi("https://doi.org/10.1145/3580305.3599540."), "10.1145/3580305.3599540");
  assert.equal(parseDoi("doi:10.1038/s41586-020-2649-2"), "10.1038/s41586-020-2649-2");
  assert.equal(parseDoi("attention is all you need"), null);

  assert.equal(parseArxivId("https://arxiv.org/abs/1706.03762v7"), "1706.03762v7");
  assert.equal(parseArxivId("arXiv:2301.07041"), "2301.07041");
  assert.equal(parseArxivId("hep-th/9711200"), "hep-th/9711200");
  assert.equal(parseArxivId("not-an-arxiv-id"), null);

  assert.equal(sanitizeBibKey("Müller 2026!"), "Muller2026");

  const formatted = formatArxivBibtex({
    arxivId: "1706.03762",
    title: "Attention Is All You Need",
    authors: ["Ashish Vaswani", "Noam Shazeer"],
    year: "2017",
    primaryClass: "cs.CL",
  });
  assert.equal(formatted.key, "vaswani2017arxiv170603");
  assert.ok(formatted.bibtex.includes("@article{vaswani2017arxiv170603,"));
  assert.ok(formatted.bibtex.includes("eprint = {1706.03762}"));
  assert.ok(hasBibKey(formatted.bibtex, formatted.key));
});

test("appendBibEntry creates/appends cleanly, deduplicates keys, and server citation routes enforce validation", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-cite-ws-"));
  try {
    await fs.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\\begin{document}Hi\\end{document}\n", "utf8");

    const sampleBib = `@article{vaswani2017,\n  title = {Attention Is All You Need},\n  author = {Vaswani, Ashish},\n  year = {2017}\n}`;
    const first = await appendBibEntry({
      projectRoot: ws,
      bibFile: "references.bib",
      key: "vaswani2017",
      bibtex: sampleBib,
    });
    assert.equal(first.added, true);
    assert.equal(first.duplicate, false);

    const dup = await appendBibEntry({
      projectRoot: ws,
      bibFile: "references.bib",
      key: "vaswani2017",
      bibtex: sampleBib,
    });
    assert.equal(dup.added, false);
    assert.equal(dup.duplicate, true);

    const srv = createPaperForgeServer({ projectRoot: ws });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const addr = srv.address();
    assert(addr && typeof addr === "object");
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const badQuery = await fetch(`${base}/api/citations/resolve`);
      assert.equal(badQuery.status, 400);

      const badBody = await fetch(`${base}/api/citations/add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "", bibtex: "" }),
      });
      assert.equal(badBody.status, 400);

      const traversal = await fetch(`${base}/api/citations/add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "k1", bibtex: sampleBib, bibFile: "../evil.bib" }),
      });
      assert.equal(traversal.status, 403);

      const addOk = await fetch(`${base}/api/citations/add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: "devlin2019",
          bibtex: "@article{devlin2019,\n  title = {BERT},\n  year = {2019}\n}",
        }),
      });
      assert.equal(addOk.status, 200);
      const addJson = (await addOk.json()) as { ok: boolean; added: boolean; bibFile: string };
      assert.equal(addJson.ok, true);
      assert.equal(addJson.added, true);
      assert.equal(addJson.bibFile, "references.bib");
    } finally {
      await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
    }
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
