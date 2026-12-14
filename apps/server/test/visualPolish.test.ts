import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import katex from "katex";
import { EditorState } from "prosemirror-state";
import { compileLatexProject, probeBinary } from "../src/compiler.ts";
import { createPaperForgeServer, ensureStarterProject } from "../src/server.ts";
import { extractBibEntries } from "../../web/src/aiDiff.ts";
import { latexToProseMirror, proseMirrorToLatex, visualSchema } from "../../web/src/visualProseMirror.ts";

// Valid 1x1 RGB PNG (transparent/white pixel)
const VALID_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

test("extractBibEntries extracts structured key, author, year, and brace-normalized title for citation picker", () => {
  const bib = `
    @inproceedings{vaswani2017,
      author = {Ashish Vaswani and Noam Shazeer},
      title = {{Attention Is All You Need}},
      year = {2017}
    }
    @book{knuth1984,
      author = "Donald E. Knuth",
      title = "The {TeX}book",
      year = "1984"
    }
  `;

  const entries = extractBibEntries([bib]);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    key: "knuth1984",
    entryType: "book",
    title: "The TeXbook",
    author: "Donald E. Knuth",
    year: "1984",
  });
  assert.equal(entries[1].key, "vaswani2017");
  assert.equal(entries[1].title, "Attention Is All You Need");
  assert.equal(entries[1].year, "2017");
});

test("Server /api/project/asset uploads, serves, and security-checks figure assets", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-asset-"));
  const srv = createPaperForgeServer({ projectRoot: ws });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  assert(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    await ensureStarterProject(ws);

    // Reject path traversal & unsafe extensions
    const travRes = await fetch(`${base}/api/project/asset?path=${encodeURIComponent("../escape.png")}`, {
      method: "POST",
      body: VALID_1X1_PNG,
    });
    assert.equal(travRes.status, 403);

    const badExtRes = await fetch(`${base}/api/project/asset?path=${encodeURIComponent("figures/script.sh")}`, {
      method: "POST",
      body: Buffer.from("#!/bin/sh\n"),
    });
    assert.equal(badExtRes.status, 400);

    // Upload valid PNG figure
    const upRes = await fetch(`${base}/api/project/asset?path=${encodeURIComponent("figures/sample.png")}`, {
      method: "POST",
      body: VALID_1X1_PNG,
    });
    assert.equal(upRes.status, 200);
    const upJson = (await upRes.json()) as { ok: boolean; path: string; assets: string[] };
    assert.equal(upJson.ok, true);
    assert.equal(upJson.path, "figures/sample.png");
    assert(upJson.assets.includes("figures/sample.png"));

    // Serve thumbnail back with exact bytes and headers
    const getRes = await fetch(`${base}/api/project/asset?path=${encodeURIComponent("figures/sample.png")}`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("content-type"), "image/png");
    assert.equal(getRes.headers.get("x-content-type-options"), "nosniff");
    const roundBytes = Buffer.from(await getRes.arrayBuffer());
    assert.deepEqual(roundBytes, VALID_1X1_PNG);
  } finally {
    await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Coauthor visual edits (KaTeX math, figure insertion, citation insertion) compile cleanly via Tectonic", async (t) => {
  // Confirm KaTeX renders equations cleanly without throwing
  const html = katex.renderToString("\\frac{a}{b} + \\alpha", { displayMode: true, throwOnError: false });
  assert(html.includes("katex"));

  const starter = [
    "\\documentclass{article}",
    "\\usepackage{graphicx}",
    "\\begin{document}",
    "",
    "\\section{Results}",
    "",
    "Draft paragraph.",
    "",
    "\\end{document}",
  ].join("\n");

  const { visualDoc, pmDoc } = latexToProseMirror(starter);
  let state = EditorState.create({ doc: pmDoc, schema: visualSchema });

  // Coauthor inserts a citation atom inside paragraph and appends a figure block
  const paraPos = 1 + state.doc.child(0).nodeSize;
  const insertCiteAt = paraPos + 1 + "Draft paragraph.".length;
  state = state.apply(
    state.tr.insert(
      insertCiteAt,
      visualSchema.nodes.cite_atom.create({ macro: "cite", optArgs: [], keys: ["knuth1984"] })
    )
  );
  state = state.apply(
    state.tr.insert(
      state.doc.content.size,
      visualSchema.nodes.figure.create({
        blockId: "blk-coauthor-fig",
        placement: "htbp",
        centered: true,
        imagePath: "figures/sample.png",
        widthSpec: "width=0.5\\linewidth",
        caption: "Dropped figure",
        label: "fig:dropped",
        rawBody: null,
      })
    )
  );

  const nextTex = proseMirrorToLatex(state.doc, visualDoc);
  assert(nextTex.includes("\\cite{knuth1984}"));
  assert(nextTex.includes("\\includegraphics[width=0.5\\linewidth]{figures/sample.png}"));

  const tec = await probeBinary("tectonic");
  if (!tec.available) {
    t.diagnostic("tectonic unavailable; skipping visual compile check");
    return;
  }

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-vis-polish-"));
  try {
    await fs.mkdir(path.join(ws, "figures"), { recursive: true });
    await fs.writeFile(path.join(ws, "figures", "sample.png"), VALID_1X1_PNG);
    await fs.writeFile(path.join(ws, "main.tex"), nextTex, "utf8");

    const compileRes = await compileLatexProject({ projectRoot: ws, entryFile: "main.tex" });
    assert.equal(compileRes.ok, true, compileRes.log);
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
