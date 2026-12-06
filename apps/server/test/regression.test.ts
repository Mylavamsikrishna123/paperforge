import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { exportDocxProject, probeBinary } from "../src/compiler.ts";
import { createPaperForgeServer, ensureStarterProject } from "../src/server.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const FIXTURES_DIR = path.join(REPO_ROOT, "fixtures", "papers");
const TEMPLATES_DIR = path.join(REPO_ROOT, "templates");

const PAPER_SLUGS = [
  "01-ieee-systems",
  "02-ml-math",
  "03-springer-lncs",
  "04-thesis-chapters",
  "05-tabular-tikz-limits",
];

async function withServer(
  options: Parameters<typeof createPaperForgeServer>[0],
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const srv = createPaperForgeServer(options);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  assert(addr && typeof addr === "object");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
  }
}

test("template APIs list IEEE/Springer/Thesis and apply files cleanly", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-tpl-"));
  try {
    await fs.writeFile(path.join(ws, "main.tex"), "% existing user draft", "utf8");

    await withServer({ projectRoot: ws, templatesDir: TEMPLATES_DIR }, async (baseUrl) => {
      const listRes = await fetch(`${baseUrl}/api/templates`);
      assert.equal(listRes.status, 200);
      const { templates } = await listRes.json();
      assert.deepEqual(
        templates.map((t: { id: string }) => t.id),
        ["ieee", "springer", "thesis"]
      );

      // Without overwrite=true, existing main.tex is preserved while missing files copy in
      const applySkipRes = await fetch(`${baseUrl}/api/templates/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId: "thesis", overwrite: false }),
      });
      assert.equal(applySkipRes.status, 200);
      const skipBody = await applySkipRes.json();
      assert(skipBody.skipped.includes("main.tex"));
      assert(skipBody.written.includes("chapters/intro.tex"));
      assert.equal(await fs.readFile(path.join(ws, "main.tex"), "utf8"), "% existing user draft");

      // With overwrite=true, IEEE starter replaces main.tex cleanly
      const applyRes = await fetch(`${baseUrl}/api/templates/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId: "ieee", overwrite: true }),
      });
      assert.equal(applyRes.status, 200);
      const mainText = await fs.readFile(path.join(ws, "main.tex"), "utf8");
      assert(mainText.includes("IEEEtran"));
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
  }
});

test("5-paper regression suite converts via Pandoc (or verifies exact CLI contract when offline)", async () => {
  const realPandoc = await probeBinary("pandoc");
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-pandoc-shim-"));
  const shimScript = path.join(binDir, "fake-pandoc.mjs");

  // Fake Pandoc shim writes non-empty ZIP/DOCX PK header and logs invoked flags for assertion
  await fs.writeFile(
    shimScript,
    [
      'import fs from "node:fs";',
      'const args = process.argv.slice(2);',
      'const oIdx = args.indexOf("-o");',
      'const outPath = oIdx >= 0 ? args[oIdx + 1] : "out.docx";',
      'const hasCiteproc = args.includes("--citeproc");',
      'const bibFlag = args.find((a) => a.startsWith("--bibliography=")) || "";',
      'fs.writeFileSync(outPath, Buffer.concat([Buffer.from("PK\\x03\\x04"), Buffer.from(JSON.stringify({ args, hasCiteproc, bibFlag }))]));',
    ].join("\n"),
    "utf8"
  );

  try {
    for (const slug of PAPER_SLUGS) {
      const paperDir = path.join(FIXTURES_DIR, slug);
      const stat = await fs.stat(paperDir);
      assert(stat.isDirectory(), `Missing fixture paper: ${slug}`);

      const expectBib = slug === "01-ieee-systems" || slug === "03-springer-lncs";

      // Verify missing binary returns clean 503 via HTTP API
      await withServer(
        { projectRoot: paperDir, pandocBin: "__nonexistent_pandoc__", templatesDir: TEMPLATES_DIR },
        async (baseUrl) => {
          const missRes = await fetch(`${baseUrl}/api/export-docx`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entry: "main.tex" }),
          });
          assert.equal(missRes.status, 503);
          assert.equal((await missRes.json()).missingBinary, "pandoc");
        }
      );

      // Verify HTTP /api/export-docx contract with real Pandoc when installed or deterministic shim otherwise
      await withServer(
        {
          projectRoot: paperDir,
          pandocBin: realPandoc.available ? (realPandoc.path || "pandoc") : process.execPath,
          pandocPrefixArgs: realPandoc.available ? [] : [shimScript],
          templatesDir: TEMPLATES_DIR,
        },
        async (baseUrl) => {
          const openFilesRes = await fetch(`${baseUrl}/api/project/files`);
          assert.equal(openFilesRes.status, 200);
          const { files } = await openFilesRes.json();
          assert(files.includes("main.tex"), `${slug} should expose main.tex`);

          const expRes = await fetch(`${baseUrl}/api/export-docx`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entry: "main.tex" }),
          });
          assert.equal(expRes.status, 200, `${slug} export failed`);
          assert.equal(
            expRes.headers.get("content-type"),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          );
          assert.equal(expRes.headers.get("content-disposition"), 'attachment; filename="main.docx"');
          const bytes = Buffer.from(await expRes.arrayBuffer());
          assert(bytes.subarray(0, 2).toString("utf8") === "PK", `${slug} .docx must be a ZIP container`);

          if (!realPandoc.available) {
            const meta = JSON.parse(bytes.subarray(4).toString("utf8"));
            assert(meta.args.includes("-f") && meta.args.includes("latex"));
            assert(meta.args.includes("-t") && meta.args.includes("docx"));
            assert.equal(meta.hasCiteproc, expectBib, `${slug} --citeproc mismatch`);
            if (expectBib) {
              assert(meta.bibFlag.endsWith("refs.bib"), `${slug} expected refs.bib`);
            }
          }
        }
      );

      // Direct unit call check
      const direct = await exportDocxProject({
        projectRoot: paperDir,
        entryFile: "main.tex",
        pandocBin: process.execPath,
        pandocPrefixArgs: [shimScript],
      });
      assert.equal(direct.ok, true);
    }
  } finally {
    await fs.rm(binDir, { recursive: true, force: true });
  }
});
