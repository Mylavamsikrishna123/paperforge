import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileLatexProject, exportDocxProject, probeBinary } from "../src/compiler.ts";
import { normalizeLatexForDocx } from "../src/docxPrep.ts";
import { createPaperForgeServer } from "../src/server.ts";
import { TEMPLATE_CATALOG, applyStarterTemplate } from "../src/templates.ts";
import { decodeZip } from "../src/zip.ts";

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
        ["ieee", "springer", "thesis", "article"]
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

test("all starter templates compile to PDF and export to clean DOCX when binaries exist", async (t) => {
  const [tec, pan] = await Promise.all([probeBinary("tectonic"), probeBinary("pandoc")]);
  if (!tec.available && !pan.available) {
    t.skip("neither tectonic nor pandoc is installed");
    return;
  }

  for (const tpl of TEMPLATE_CATALOG) {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), `pf-tpl-build-${tpl.id}-`));
    try {
      await applyStarterTemplate({
        templatesDir: TEMPLATES_DIR,
        projectRoot: ws,
        templateId: tpl.id,
        overwrite: true,
      });
      if (tec.available) {
        const comp = await compileLatexProject({ projectRoot: ws, entryFile: "main.tex" });
        assert.equal(comp.ok, true, `${tpl.id} template failed Tectonic compile: ${comp.log}`);
        assert(comp.pdf && comp.pdf.subarray(0, 5).toString("utf8") === "%PDF-");
      }
      if (pan.available) {
        const doc = await exportDocxProject({ projectRoot: ws, entryFile: "main.tex" });
        assert.equal(doc.ok, true, `${tpl.id} template failed Pandoc DOCX export: ${doc.log}`);
        assert(doc.docx && doc.docx.subarray(0, 2).toString("utf8") === "PK");
      }
    } finally {
      await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

test("DOCX resolves citations from two comma-separated bibliographies", async (t) => {
  if (!(await probeBinary("pandoc")).available) {
    t.skip("pandoc binary not installed");
    return;
  }
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-multi-bib-"));
  try {
    await fs.mkdir(path.join(ws, "refs"));
    await fs.writeFile(path.join(ws, "main.tex"), [
      "\\documentclass{article}",
      "\\begin{document}",
      "See \\cite{first} and \\cite{second}.",
      "\\bibliography{alpha, refs/beta.bib}",
      "\\end{document}",
    ].join("\n"));
    await fs.writeFile(path.join(ws, "alpha.bib"),
      "@book{first, author={Frost, Ada}, title={Alpine Maps}, year={2020}}");
    await fs.writeFile(path.join(ws, "refs", "beta.bib"),
      "@book{second, author={Rivera, Ben}, title={Coastal Charts}, year={2021}}");

    const result = await exportDocxProject({ projectRoot: ws, entryFile: "main.tex" });
    assert.equal(result.ok, true, result.log);
    assert(result.docx);
    const xml = decodeZip(result.docx).find((e) => e.name === "word/document.xml")?.data.toString("utf8");
    assert(xml);
    const text = xml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /See .*Frost.* and .*Rivera/);
    assert.match(text, /Alpine Maps/i);
    assert.match(text, /Coastal Charts/i);
    assert.doesNotMatch(result.log, /citation .* not found/i);
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
  }
});

test("5-paper regression suite converts via Pandoc (or verifies exact CLI contract when offline)", async (t) => {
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
    await t.test("passes each available bibliography once in declaration order", async () => {
      const ws = path.join(binDir, "paper");
      await fs.mkdir(ws);
      await fs.writeFile(path.join(ws, "main.tex"),
        "% \\bibliography{unused}\n\\bibliography{missing, zeta, alpha.bib, zeta.bib}");
      for (const name of ["alpha.bib", "zeta.bib", "unused.bib"]) {
        await fs.writeFile(path.join(ws, name), "");
      }
      const result = await exportDocxProject({
        projectRoot: ws,
        entryFile: "main.tex",
        pandocBin: process.execPath,
        pandocPrefixArgs: [shimScript],
      });
      assert(result.ok && result.docx, result.log);
      const { args }: { args: string[] } = JSON.parse(result.docx.subarray(4).toString("utf8"));
      assert.equal(args.filter((a) => a === "--citeproc").length, 1);
      const bibs = args.filter((a) => a.startsWith("--bibliography="));
      assert.deepEqual(bibs.map((a) => path.basename(a.slice("--bibliography=".length))), ["zeta.bib", "alpha.bib"]);
    });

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

          if (realPandoc.available) {
            const entries = decodeZip(bytes);
            const docXml = entries.find((e) => e.name === "word/document.xml")?.data.toString("utf8") || "";
            const stylesXml = entries.find((e) => e.name === "word/styles.xml")?.data.toString("utf8") || "";
            const plainText = docXml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

            assert(stylesXml.includes('w:color="1E293B"'), `${slug} should embed templates/reference.docx styles`);
            if (slug === "01-ieee-systems") {
              assert(plainText.includes("Krishna"), "IEEE author block missing");
              assert(plainText.includes("Index Terms:"), "IEEEkeywords missing");
            } else if (slug === "02-ml-math") {
              assert(/<m:oMath/.test(docXml), "ML math equations missing native Word OMML");
              assert(!docXml.includes("&amp;"), "align block leaked literal &amp; into OMML");
            } else if (slug === "03-springer-lncs") {
              assert(plainText.includes("Open Science Lab"), "LNCS institute block missing");
              assert(plainText.includes("Lamport"), "Springer citation missing");
            } else if (slug === "04-thesis-chapters") {
              assert(plainText.includes("Prior Work"), "Split chapter \\input missing in DOCX");
              assert(plainText.includes("Chapter 1"), "Chapter cross-reference missing");
            } else if (slug === "05-tabular-tikz-limits") {
              assert(/<w:tbl>/.test(docXml), "Booktabs table missing native Word table");
              assert(plainText.includes("Table 1:"), "Numbered table caption missing");
              assert(plainText.includes("Figure 1:"), "Numbered figure caption missing");
            }
          } else {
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

test("DOCX fix pass normalizes tabularx, resizebox, eqref/autoref, and embeds local PNG figures", async (t) => {
  const realPandoc = await probeBinary("pandoc");
  if (!realPandoc.available) {
    t.skip("pandoc binary not installed");
    return;
  }

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-docx-fix-"));
  try {
    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    await fs.writeFile(path.join(ws, "chart.png"), png1x1);
    await fs.writeFile(
      path.join(ws, "paper.tex"),
      [
        "\\documentclass{article}",
        "\\usepackage{amsmath,booktabs,tabularx,graphicx}",
        "\\newcolumntype{Y}{>{\\centering\\arraybackslash}X}",
        "\\begin{document}",
        "\\section{Analysis}\\label{sec:an}",
        "See Equation~\\eqref{eq:first}, \\autoref{tab:res}, and \\cref{fig:plot}.",
        "\\begin{equation}\\label{eq:first}",
        "\\mathcal{L} = \\alpha + \\beta",
        "\\end{equation}",
        "\\begin{table}[h]",
        "\\caption{Benchmark}\\label{tab:res}",
        "\\resizebox{\\textwidth}{!}{",
        "\\begin{tabularx}{\\textwidth}{lYr}",
        "\\toprule[1pt]",
        "Model & Split & Acc \\\\",
        "\\midrule",
        "RF & 70/30 & 0.94 \\\\",
        "\\bottomrule",
        "\\end{tabularx}",
        "}",
        "\\end{table}",
        "\\begin{figure}[h]",
        "\\includegraphics[width=0.8\\textwidth]{chart}",
        "\\caption{Accuracy Curve}\\label{fig:plot}",
        "\\end{figure}",
        "\\end{document}",
      ].join("\n"),
      "utf8"
    );

    const res = await exportDocxProject({ projectRoot: ws, entryFile: "paper.tex" });
    assert.equal(res.ok, true);
    assert(res.docx);
    const entries = decodeZip(res.docx);
    const docXml = entries.find((e) => e.name === "word/document.xml")?.data.toString("utf8") || "";
    const plain = docXml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

    assert(/<m:oMath/.test(docXml), "Expected native OMML equation");
    assert(/<w:tbl>/.test(docXml), "Expected native Word table from resized tabularx");
    assert(entries.some((e) => e.name.startsWith("word/media/")), "Expected embedded chart.png in word/media/");
    assert(plain.includes("(1)"), "Expected \\eqref{eq:first} to resolve to (1)");
    assert(plain.includes("Table 1"), "Expected \\autoref{tab:res} to resolve to Table 1");
    assert(plain.includes("Figure 1"), "Expected \\cref{fig:plot} to resolve to Figure 1");
    assert(plain.includes("Accuracy Curve"), "Expected figure caption");
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("DOCX normalizes siunitx S columns and flattens \\multirow cells cleanly", async (t) => {
  const input = [
    "\\documentclass{article}",
    "\\usepackage{booktabs,siunitx,multirow}",
    "\\begin{document}",
    "\\begin{table}[h]",
    "\\caption{Ablation}\\label{tab:ablation}",
    "\\begin{tabular}{l S[table-format=2.2] S}",
    "\\toprule",
    "Group & {Score} & {Delta} \\\\",
    "\\midrule",
    "\\multirow{2}{*}{Baseline} & 91.40 & 0.12 \\\\",
    " & 92.10 & 0.82 \\\\",
    "\\bottomrule",
    "\\end{tabular}",
    "\\end{table}",
    "\\end{document}",
  ].join("\n");

  const prepared = normalizeLatexForDocx(input, []);
  assert(prepared.includes("\\begin{tabular}{lrr}"), `Expected normalized tabular spec, got:\n${prepared}`);
  assert(!prepared.includes("\\multirow"), "Expected \\multirow macro to be flattened");
  assert(prepared.includes("Baseline & 91.40 & 0.12"), "Expected flattened \\multirow cell text");

  if (!(await probeBinary("pandoc")).available) {
    t.skip("pandoc binary not installed");
    return;
  }
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-siunitx-"));
  try {
    await fs.writeFile(path.join(ws, "main.tex"), input, "utf8");
    const res = await exportDocxProject({ projectRoot: ws, entryFile: "main.tex" });
    assert.equal(res.ok, true, res.log);
    assert(res.docx);
    const docXml = decodeZip(res.docx).find((e) => e.name === "word/document.xml")?.data.toString("utf8") || "";
    assert(/<w:tbl>/.test(docXml), "Expected native Word <w:tbl> for siunitx/multirow table");
    const plain = docXml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert(plain.includes("Baseline"), "Expected Baseline cell in DOCX");
    assert(plain.includes("91.40"), "Expected numeric cell in DOCX");
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
