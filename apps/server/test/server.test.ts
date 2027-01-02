import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { MAX_COMPILE_TIMEOUT_MS, buildEngineArgs, compileLatexProject, parseTexDiagnostics, probeBinary } from "../src/compiler.ts";
import { PathSecurityError, isLoopbackRequest, safeResolveInside } from "../src/security.ts";
import { createPaperForgeServer, detectMainTex, ensureStarterProject } from "../src/server.ts";
import { forwardSyncLookup, parseSyncTexContent, reverseSyncLookup } from "../src/synctex.ts";
import { ZipFormatError, decodeZip, encodeZip } from "../src/zip.ts";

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

test("safeResolveInside rejects traversal and drive prefixes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pf-sec-"));
  try {
    const valid = await safeResolveInside(root, "sections/intro.tex");
    assert(valid.startsWith(await fs.realpath(root)));

    await assert.rejects(() => safeResolveInside(root, "../escape.tex"), PathSecurityError);
    await assert.rejects(() => safeResolveInside(root, "C:\\Windows\\win.ini"), PathSecurityError);
    await assert.rejects(() => safeResolveInside(root, "/etc/passwd"), PathSecurityError);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("parseTexDiagnostics parses Tectonic and classic TeX errors", () => {
  const tectonicOut = [
    "note: running xelatex",
    "error: main.tex:14: Undefined control sequence.",
    "warning: refs.bib:3: Empty author field",
  ].join("\n");
  const d1 = parseTexDiagnostics(tectonicOut, "main.tex");
  assert.equal(d1.length, 2);
  assert.deepEqual(d1[0], {
    file: "main.tex",
    line: 14,
    column: 1,
    severity: "error",
    message: "Undefined control sequence.",
    raw: "error: main.tex:14: Undefined control sequence.",
  });
  assert.equal(d1[1].severity, "warning");

  const classicOut = "! Missing $ inserted.\n<inserted text>\nl.27 Let x_i be";
  const d2 = parseTexDiagnostics(classicOut, "draft.tex");
  assert.equal(d2.length, 1);
  assert.equal(d2[0].line, 27);
  assert(d2[0].message.includes("Missing $ inserted."));

  const dupOut = [
    "warning: refs.bib:2: Unused reference",
    "error: paper.tex:37: LaTeX Error: File `elk-creative' not found.",
    "! LaTeX Error: File `elk-creative' not found.",
    "l.37 \\section",
    "error: main.tex: File ended while scanning use of \\textbf.",
  ].join("\n");
  const d3 = parseTexDiagnostics(dupOut, "paper.tex");
  assert.equal(d3.length, 3);
  assert.equal(d3[0].severity, "error");
  assert.equal(d3[1].severity, "error");
  assert.equal(d3[2].severity, "warning");
});

test("server API supports health, open folder, save/read files, and rejects traversal", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-ws-"));
  const secondDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-ws2-"));
  try {
    await ensureStarterProject(ws);
    await fs.writeFile(path.join(secondDir, "paper.tex"), "\\documentclass{article}\\begin{document}Hi\\end{document}", "utf8");

    await withServer({ projectRoot: ws, tectonicBin: "__nonexistent_tectonic_bin__" }, async (baseUrl) => {
      const hRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(hRes.status, 200);
      const h = await hRes.json();
      assert.equal(h.ok, true);
      assert.equal(h.tectonic.available, false);

      // List & read starter files
      const fRes = await fetch(`${baseUrl}/api/project/files`);
      const fData = await fRes.json();
      assert(fData.files.includes("main.tex"));
      assert(fData.files.includes("references.bib"));

      // Save updated file
      const putRes = await fetch(`${baseUrl}/api/project/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "chapters/ch1.tex", content: "\\section{One}\nHello." }),
      });
      assert.equal(putRes.status, 200);

      const getRes = await fetch(`${baseUrl}/api/project/file?path=chapters/ch1.tex`);
      assert.equal(getRes.status, 200);
      assert.equal((await getRes.json()).content, "\\section{One}\nHello.");

      // Traversal rejected with 403
      const travRes = await fetch(`${baseUrl}/api/project/file?path=../secret.txt`);
      assert.equal(travRes.status, 403);

      // Untrusted Origin rejected with 403
      const badOriginRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: "https://evil.example" },
      });
      assert.equal(badOriginRes.status, 403);

      // Missing tectonic returns 503 JSON cleanly
      const compRes = await fetch(`${baseUrl}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "main.tex" }),
      });
      assert.equal(compRes.status, 503);
      assert.equal((await compRes.json()).missingBinary, "tectonic");

      // Open another folder
      const openRes = await fetch(`${baseUrl}/api/project/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: secondDir }),
      });
      assert.equal(openRes.status, 200);
      const opened = await openRes.json();
      assert(opened.files.includes("paper.tex"));
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
    await fs.rm(secondDir, { recursive: true, force: true });
  }
});

test("compile endpoint returns PDF on success and structured diagnostics on failure", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-comp-"));
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-bin-"));
  try {
    await ensureStarterProject(ws);
    await fs.writeFile(path.join(ws, "broken.tex"), "\\documentclass{article}\\begin{document}\\badcmd\\end{document}", "utf8");

    // Cross-platform mock tectonic shim driven by Node
    const scriptPath = path.join(binDir, "fake-tectonic.mjs");
    await fs.writeFile(
      scriptPath,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        'const args = process.argv.slice(2);',
        'const outIdx = args.indexOf("--outdir");',
        'const outDir = outIdx >= 0 ? args[outIdx + 1] : ".";',
        'const entry = args[args.length - 1];',
        'if (entry.endsWith("broken.tex")) {',
        '  console.error("error: broken.tex:1: Undefined control sequence.");',
        '  process.exit(1);',
        '}',
        'const pdfName = path.basename(entry, path.extname(entry)) + ".pdf";',
        'fs.writeFileSync(path.join(outDir, pdfName), "%PDF-1.4\\n%fake\\n");',
      ].join("\n"),
      "utf8"
    );

    await withServer(
      { projectRoot: ws, tectonicBin: process.execPath, tectonicPrefixArgs: [scriptPath] },
      async (baseUrl) => {
      const okRes = await fetch(`${baseUrl}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "main.tex" }),
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("content-type"), "application/pdf");
      const pdfBytes = Buffer.from(await okRes.arrayBuffer());
      assert(pdfBytes.toString("utf8").startsWith("%PDF-1.4"));

      const errRes = await fetch(`${baseUrl}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "broken.tex" }),
      });
      assert.equal(errRes.status, 422);
      const errBody = await errRes.json();
      assert.equal(errBody.ok, false);
      assert.equal(errBody.diagnostics[0].file, "broken.tex");
      assert.equal(errBody.diagnostics[0].line, 1);
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(binDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("compileLatexProject cancels cleanly via AbortSignal", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-abort-"));
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-abort-bin-"));
  const slowScript = path.join(binDir, "slow-tectonic.mjs");
  try {
    await ensureStarterProject(ws);
    await fs.writeFile(slowScript, "setTimeout(() => {}, 10_000);\n", "utf8");

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 80);

    const res = await compileLatexProject({
      projectRoot: ws,
      entryFile: "main.tex",
      tectonicBin: process.execPath,
      tectonicPrefixArgs: [slowScript],
      signal: ac.signal,
    });
    assert.equal(res.ok, false);
    assert.equal(res.aborted, true);
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(binDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("detectMainTex selects documentclass entry over helper and split section files", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-main-"));
  try {
    await fs.mkdir(path.join(ws, "sections"), { recursive: true });
    await fs.writeFile(path.join(ws, "elksty.tex"), "% helper style\n\\newcommand{\\foo}{bar}\n", "utf8");
    await fs.writeFile(path.join(ws, "sections", "method.tex"), "\\section{Method}\nDetails.\n", "utf8");
    await fs.writeFile(
      path.join(ws, "fmg_audit_tjeecs.tex"),
      "\\documentclass{elektr}\n\\begin{document}\n\\input{sections/method}\n\\end{document}\n",
      "utf8"
    );

    const files = ["elksty.tex", "fmg_audit_tjeecs.tex", "sections/method.tex"];
    assert.equal(await detectMainTex(ws, files), "fmg_audit_tjeecs.tex");
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
  }
});

test("File API supports create, rename (with conflict/traversal checks), and delete", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-crud-"));
  try {
    await ensureStarterProject(ws);
    await withServer({ projectRoot: ws }, async (base) => {
      // Create nested section
      const createRes = await fetch(`${base}/api/project/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "sections/intro.tex", content: "\\section{Intro}\nHello." }),
      });
      assert.equal(createRes.status, 200);
      const created = (await createRes.json()) as { files: string[]; entryFile: string | null };
      assert.equal(created.entryFile, "main.tex");
      assert(created.files.includes("sections/intro.tex"));

      // Rename section
      const renRes = await fetch(`${base}/api/project/file/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPath: "sections/intro.tex", newPath: "sections/method.tex" }),
      });
      assert.equal(renRes.status, 200);
      const renamed = (await renRes.json()) as { files: string[] };
      assert(!renamed.files.includes("sections/intro.tex"));
      assert(renamed.files.includes("sections/method.tex"));

      // Reject rename onto existing file
      const conflictRes = await fetch(`${base}/api/project/file/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPath: "sections/method.tex", newPath: "main.tex" }),
      });
      assert.equal(conflictRes.status, 409);

      // Reject path traversal on rename & delete
      const travRen = await fetch(`${base}/api/project/file/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPath: "sections/method.tex", newPath: "../escape.tex" }),
      });
      assert.equal(travRen.status, 403);

      const travDel = await fetch(`${base}/api/project/file?path=../escape.tex`, { method: "DELETE" });
      assert.equal(travDel.status, 403);

      // Delete split section
      const delRes = await fetch(`${base}/api/project/file?path=sections/method.tex`, { method: "DELETE" });
      assert.equal(delRes.status, 200);
      const deleted = (await delRes.json()) as { files: string[] };
      assert(!deleted.files.includes("sections/method.tex"));

      const missingDel = await fetch(`${base}/api/project/file?path=sections/missing.tex`, { method: "DELETE" });
      assert.equal(missingDel.status, 404);
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
  }
});

test("Multi-file project with elektr.cls (if present) and split \\input section compiles via detected main entry", async (t) => {
  const tectonic = await probeBinary("tectonic");
  if (!tectonic.available) {
    t.skip("tectonic binary not installed");
    return;
  }

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-multifile-"));
  const elektrPath = "C:\\Users\\mvk80\\OneDrive\\Desktop\\tjeecs-blind-manuscript-upload\\elektr.cls";
  let hasElektr = false;
  try {
    await fs.copyFile(elektrPath, path.join(ws, "elektr.cls"));
    hasElektr = true;
  } catch {
    hasElektr = false;
  }

  try {
    await fs.mkdir(path.join(ws, "sections"), { recursive: true });
    await fs.writeFile(
      path.join(ws, "sections", "method.tex"),
      "\\section{Methodology}\nWe cite prior work~\\cite{knuth1984}.\n",
      "utf8"
    );
    await fs.writeFile(
      path.join(ws, "refs.bib"),
      "@book{knuth1984, author={Donald E. Knuth}, title={The TeXbook}, year={1984}, publisher={Addison-Wesley}}\n",
      "utf8"
    );
    const mainTex = hasElektr
      ? [
          "\\documentclass{elektr}",
          "\\usepackage{hyperref}",
          "\\usepackage{amsfonts,amssymb,amsmath,graphicx,booktabs,tabularx}",
          "\\yil{}\\vol{}\\fpage{}\\lpage{}\\doi{}",
          "\\title{Multi-File Smoke Test}",
          "\\author[PaperForge]{PaperForge}",
          "\\begin{document}",
          "\\maketitle",
          "\\begin{abstract}Split section smoke test.\\keywords{latex, split}\\end{abstract}",
          "\\input{sections/method}",
          "\\begin{thebibliography}{1}",
          "\\bibitem{knuth1984} Donald E. Knuth, The TeXbook, 1984.",
          "\\end{thebibliography}",
          "\\end{document}",
          "",
        ].join("\n")
      : [
          "\\documentclass{article}",
          "\\title{Multi-File Smoke Test}",
          "\\author{PaperForge}",
          "\\begin{document}",
          "\\maketitle",
          "\\input{sections/method}",
          "\\begin{thebibliography}{1}",
          "\\bibitem{knuth1984} Donald E. Knuth, The TeXbook, 1984.",
          "\\end{thebibliography}",
          "\\end{document}",
          "",
        ].join("\n");
    await fs.writeFile(path.join(ws, "manuscript.tex"), mainTex, "utf8");

    await withServer({ projectRoot: ws }, async (base) => {
      // Omit `entry` so server relies on detectMainTex
      const res = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.status !== 200) {
        const errBody = await res.text();
        assert.fail(`Expected 200 PDF, got ${res.status}: ${errBody}`);
      }
      assert.equal(res.headers.get("content-type"), "application/pdf");
      const buf = Buffer.from(await res.arrayBuffer());
      assert.equal(buf.subarray(0, 5).toString("utf8"), "%PDF-");
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
  }
});

test("ZIP codec rejects path traversal and corrupted archives", () => {
  const malicious = encodeZip([{ name: "../escape.tex", data: Buffer.from("bad", "utf8") }]);
  assert.throws(() => decodeZip(malicious), ZipFormatError);

  const absPath = encodeZip([{ name: "C:/Windows/win.ini", data: Buffer.from("bad", "utf8") }]);
  assert.throws(() => decodeZip(absPath), ZipFormatError);

  const valid = encodeZip([{ name: "paper.tex", data: Buffer.from("\\documentclass{article}", "utf8") }]);
  valid[40] ^= 0xff; // corrupt stored payload byte so CRC32 mismatch triggers
  assert.throws(() => decodeZip(valid), ZipFormatError);
});

test("ZIP codec and import-zip report specific messages for size, count, encrypted, and ZIP64 limits", async () => {
  // 1. Entry count limit (with actual count and limit)
  const manyFiles = encodeZip(
    Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.tex`, data: Buffer.from("x") }))
  );
  assert.throws(
    () => decodeZip(manyFiles, { maxEntries: 3 }),
    (err: unknown) => err instanceof ZipFormatError && /This zip has 5 files; the limit is 3\./.test(err.message)
  );
  const overDefaultEntries = encodeZip(
    Array.from({ length: 251 }, (_, i) => ({ name: `f${i}.tex`, data: Buffer.from("x") }))
  );
  assert.throws(
    () => decodeZip(overDefaultEntries),
    (err: unknown) => err instanceof ZipFormatError && /This zip has 251 files; the limit is 250\./.test(err.message)
  );

  // 2. Uncompressed size limit (declared total and deflate expansion guard)
  const uncompressedArchive = encodeZip([
    { name: "a.tex", data: Buffer.alloc(600, 0x61) },
    { name: "b.tex", data: Buffer.alloc(600, 0x62) },
  ]);
  assert.throws(
    () => decodeZip(uncompressedArchive, { maxTotalBytes: 1024 }),
    (err: unknown) =>
      err instanceof ZipFormatError && /This zip is 1\.2 KB uncompressed; the limit is 1 KB\./.test(err.message)
  );

  // Spoof declared uncompressed size in central directory to exercise inflateRawSync maxOutputLength
  const bombArchive = encodeZip([{ name: "bomb.tex", data: Buffer.alloc(4096, 0x41) }]);
  const cdPos = bombArchive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert(cdPos >= 0);
  bombArchive.writeUInt32LE(10, cdPos + 24);
  assert.throws(
    () => decodeZip(bombArchive, { maxTotalBytes: 512 }),
    (err: unknown) =>
      err instanceof ZipFormatError && /expands beyond the 512 bytes uncompressed limit.*bomb\.tex/i.test(err.message)
  );

  // 3. Compressed size limit (decodeZip and HTTP 413 endpoint)
  const sampleZip = encodeZip([{ name: "paper.tex", data: Buffer.from("hello world", "utf8") }]);
  assert.throws(
    () => decodeZip(sampleZip, { maxCompressedBytes: 64 }),
    (err: unknown) =>
      err instanceof ZipFormatError &&
      new RegExp(`This zip is ${sampleZip.length} bytes compressed; the limit is 64 bytes\\.`).test(err.message)
  );

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-zip-limits-"));
  try {
    await ensureStarterProject(ws);
    await withServer({ projectRoot: ws, maxZipBytes: 64 }, async (base) => {
      const res = await fetch(`${base}/api/project/import-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: new Uint8Array(sampleZip),
      });
      assert.equal(res.status, 413);
      const body = (await res.json()) as { error: string };
      assert.match(body.error, new RegExp(`This zip is ${sampleZip.length} bytes compressed; the limit is 64 bytes\\.`));
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
  }

  // 4. Encrypted archive (central directory general purpose bit 0 set)
  const encryptedZip = encodeZip([{ name: "secret.tex", data: Buffer.from("top secret", "utf8") }]);
  const encCdPos = encryptedZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert(encCdPos >= 0);
  encryptedZip.writeUInt16LE(encryptedZip.readUInt16LE(encCdPos + 8) | 0x0001, encCdPos + 8);
  assert.throws(
    () => decodeZip(encryptedZip),
    (err: unknown) =>
      err instanceof ZipFormatError && /Encrypted \(password-protected\) ZIP archives are not supported \(secret\.tex\)/.test(err.message)
  );

  // 5. ZIP64 archive (EOCD 0xffff sentinel)
  const zip64 = encodeZip([{ name: "main.tex", data: Buffer.from("hi", "utf8") }]);
  const eocdPos = zip64.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert(eocdPos >= 0);
  zip64.writeUInt16LE(0xffff, eocdPos + 10);
  assert.throws(
    () => decodeZip(zip64),
    (err: unknown) => err instanceof ZipFormatError && /ZIP64 archives are not supported/i.test(err.message)
  );
});

test("ZIP codec compares normalized paths case-insensitively, not just basenames", () => {
  const file = (name: string) => ({ name, data: Buffer.from("text") });
  const duplicate = encodeZip([file("Sections/Intro.tex"), file("sections/./intro.tex")]);
  assert.throws(() => decodeZip(duplicate), ZipFormatError);

  const distinct = encodeZip([file("one/main.tex"), file("two/Main.tex")]);
  assert.deepEqual(decodeZip(distinct).map((entry) => entry.name), ["one/main.tex", "two/Main.tex"]);
});

test("ZIP import rejects case collisions before clearing or writing any files", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-zip-case-"));
  try {
    await fs.writeFile(path.join(ws, "existing.tex"), "keep me");
    const archive = encodeZip([
      { name: "notes.txt", data: Buffer.from("must not be extracted") },
      { name: "Main.tex", data: Buffer.from("first") },
      { name: "main.tex", data: Buffer.from("second") },
    ]);
    await withServer({ projectRoot: ws }, async (base) => {
      for (const query of ["", "?mode=merge"]) {
        const res = await fetch(`${base}/api/project/import-zip${query}`, {
          method: "POST",
          headers: { "Content-Type": "application/zip" },
          body: new Uint8Array(archive),
        });
        assert.equal(res.status, 400);
        assert.match((await res.json()).error, /duplicate ZIP entry/i);
        assert.deepEqual(await fs.readdir(ws), ["existing.tex"]);
        assert.equal(await fs.readFile(path.join(ws, "existing.tex"), "utf8"), "keep me");
      }
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true });
  }
});

test("ZIP round-trip works: import Prism/Overleaf zip, compile, export zip, and re-import", async () => {
  const tectonic = await probeBinary("tectonic");
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-zip-"));
  try {
    await ensureStarterProject(ws);
    await fs.mkdir(path.join(ws, ".git"), { recursive: true });
    await fs.writeFile(path.join(ws, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");

    // Simulate an Overleaf / Prism export wrapped inside a top-level folder + macOS metadata
    const prismZip = encodeZip([
      {
        name: "prism-export/paper.tex",
        data: Buffer.from(
          "\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n",
          "utf8"
        ),
      },
      {
        name: "prism-export/sections/intro.tex",
        data: Buffer.from("\\section{Imported}\nMigrated cleanly.\n", "utf8"),
      },
      {
        name: "__MACOSX/prism-export/._paper.tex",
        data: Buffer.from("mac-resource-fork", "utf8"),
      },
    ]);

    await withServer({ projectRoot: ws }, async (base) => {
      // Reject bad traversal zip without clobbering workspace
      const badZip = encodeZip([{ name: "../../evil.tex", data: Buffer.from("nope", "utf8") }]);
      const badRes = await fetch(`${base}/api/project/import-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: new Uint8Array(badZip),
      });
      assert.equal(badRes.status, 400);

      // 1. Import Prism zip
      const importRes = await fetch(`${base}/api/project/import-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: new Uint8Array(prismZip),
      });
      assert.equal(importRes.status, 200);
      const imported = (await importRes.json()) as { imported: number; files: string[]; entryFile: string | null };
      assert.equal(imported.imported, 2);
      assert.equal(imported.entryFile, "paper.tex");
      assert.deepEqual(imported.files, ["paper.tex", "sections/intro.tex"]);
      // .git metadata preserved across replace-mode import
      assert.equal(await fs.readFile(path.join(ws, ".git", "HEAD"), "utf8"), "ref: refs/heads/main\n");

      // 2. Compile imported project
      if (tectonic.available) {
        const compRes = await fetch(`${base}/api/compile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        assert.equal(compRes.status, 200);
        const pdf = Buffer.from(await compRes.arrayBuffer());
        assert.equal(pdf.subarray(0, 5).toString("utf8"), "%PDF-");
      }

      // 3. Export project (.zip)
      const exportRes = await fetch(`${base}/api/project/export-zip`);
      assert.equal(exportRes.status, 200);
      assert.equal(exportRes.headers.get("content-type"), "application/zip");
      const exportedZip = Buffer.from(await exportRes.arrayBuffer());

      // Mutate workspace and verify re-import restores exact files
      await fetch(`${base}/api/project/file?path=sections/intro.tex`, { method: "DELETE" });

      // 4. Re-import exported zip
      const reimportRes = await fetch(`${base}/api/project/import-zip`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: new Uint8Array(exportedZip),
      });
      assert.equal(reimportRes.status, 200);
      const reimported = (await reimportRes.json()) as { files: string[]; entryFile: string | null };
      assert.equal(reimported.entryFile, "paper.tex");
      assert.deepEqual(reimported.files, ["paper.tex", "sections/intro.tex"]);
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Security pass: blocks write18, /etc/passwd, traversal entries, non-loopback Origin, and isolates compile cwd", async () => {
  assert.equal(MAX_COMPILE_TIMEOUT_MS, 60_000);
  assert.equal(isLoopbackRequest(undefined, undefined), false);
  assert.equal(isLoopbackRequest("127.0.0.1:4311", undefined), true);
  assert.equal(isLoopbackRequest("localhost:5173", "https://evil.example"), false);

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-secpass-"));
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-secbin-"));
  const sentinel = path.join(ws, "invoked.txt");
  const spyScript = path.join(binDir, "spy-tectonic.mjs");
  try {
    await fs.writeFile(
      spyScript,
      [
        'import fs from "node:fs";',
        'import path from "node:path";',
        `fs.writeFileSync(${JSON.stringify(sentinel)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }));`,
        'const args = process.argv.slice(2);',
        'const outIdx = args.indexOf("--outdir");',
        'const outDir = args[outIdx + 1];',
        'const entry = args[args.length - 1];',
        'const pdfName = path.basename(entry, path.extname(entry)) + ".pdf";',
        'fs.writeFileSync(path.join(outDir, pdfName), "%PDF-1.4\\n%isolated\\n");',
      ].join("\n"),
      "utf8"
    );

    await fs.writeFile(
      path.join(ws, "write18.tex"),
      "\\documentclass{article}\n\\begin{document}\n\\immediate\\write18{echo PWNED > pwned.txt}\n\\end{document}\n",
      "utf8"
    );
    await fs.writeFile(
      path.join(ws, "passwd.tex"),
      "\\documentclass{article}\n\\begin{document}\n\\input{/etc/passwd}\n\\end{document}\n",
      "utf8"
    );
    await fs.writeFile(
      path.join(ws, "escape.tex"),
      "\\documentclass{article}\n\\begin{document}\n\\input{../../secret.tex}\n\\openin1=C:/Windows/win.ini\n\\end{document}\n",
      "utf8"
    );
    await fs.writeFile(
      path.join(ws, "safe.tex"),
      "\\documentclass{article}\n\\begin{document}\n% \\write18{ignored comment} \\input{/etc/passwd}\nHello.\n\\end{document}\n",
      "utf8"
    );

    await withServer({ projectRoot: ws, tectonicBin: process.execPath, tectonicPrefixArgs: [spyScript] }, async (base) => {
      // Malicious \write18 must fail BEFORE binary is even spawned
      const w18 = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "write18.tex" }),
      });
      assert.equal(w18.status, 422);
      const w18Body = (await w18.json()) as { diagnostics: Array<{ message: string }> };
      assert(w18Body.diagnostics.some((d) => d.message.includes("write18")));

      // Malicious \input{/etc/passwd} must fail safely
      const pwd = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "passwd.tex" }),
      });
      assert.equal(pwd.status, 422);
      const pwdBody = (await pwd.json()) as { diagnostics: Array<{ message: string }> };
      assert(pwdBody.diagnostics.some((d) => d.message.includes("/etc/passwd")));

      // Relative parent escape + \openin absolute Windows path must fail safely
      const esc = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "escape.tex" }),
      });
      assert.equal(esc.status, 422);
      const escBody = (await esc.json()) as { diagnostics: Array<{ file: string; message: string }> };
      assert.equal(escBody.diagnostics.filter((d) => d.file === "escape.tex").length, 2);

      // Binary was NEVER spawned on any malicious payload
      await assert.rejects(() => fs.access(sentinel));

      // Remove malicious fixtures so workspace contains only clean safe.tex
      await Promise.all([
        fs.unlink(path.join(ws, "write18.tex")),
        fs.unlink(path.join(ws, "passwd.tex")),
        fs.unlink(path.join(ws, "escape.tex")),
      ]);

      // Path traversal via /api/compile & /api/project/file returns 403
      const travCompile = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "../outside.tex" }),
      });
      assert.equal(travCompile.status, 403);

      // Non-loopback Origin rejected with 403
      const badOrigin = await fetch(`${base}/api/health`, {
        headers: { Origin: "https://attacker.example" },
      });
      assert.equal(badOrigin.status, 403);

      // Benign commented TeX compiles with --untrusted inside an isolated temp dir (cwd !== ws)
      const okRes = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "safe.tex" }),
      });
      assert.equal(okRes.status, 200);
      const invoked = JSON.parse(await fs.readFile(sentinel, "utf8")) as { cwd: string; args: string[] };
      assert.notEqual(path.resolve(invoked.cwd), await fs.realpath(ws));
      assert(invoked.args.includes("--untrusted"));
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(binDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("SyncTeX parser performs forward and reverse lookups across split files and pages", () => {
  const sample = [
    "SyncTeX Version:1",
    "Input:1:/tmp/stage/main.tex",
    "Input:2:/tmp/stage/sections/intro.tex",
    "Output:pdf",
    "Magnification:1000",
    "Unit:1",
    "X Offset:0",
    "Y Offset:0",
    "Content:",
    "{1",
    "(1,12:4736287,6578176:26214400,657818,0",
    "h1,12:4736287,6578176:26214400,657818,0",
    ")",
    "}1",
    "{4",
    "(2,45:4736287,13156352:26214400,657818,0",
    "h2,45:4736287,13156352:26214400,657818,0",
    ")",
    "}4",
  ].join("\n");

  const idx = parseSyncTexContent(sample, "/tmp/stage", "main.tex");
  const fwd = forwardSyncLookup(idx, "sections/intro.tex", 45);
  assert.equal(fwd.found, true);
  if (fwd.found) {
    assert.equal(fwd.page, 4);
    assert.equal(fwd.file, "sections/intro.tex");
    assert(fwd.xPt > 70 && fwd.xPt < 75);
    assert(fwd.yPt > 185 && fwd.yPt < 205);

    const rev = reverseSyncLookup(idx, fwd.page, fwd.xPt + 10, fwd.yPt + 5);
    assert.equal(rev.found, true);
    if (rev.found) {
      assert.equal(rev.file, "sections/intro.tex");
      assert.equal(rev.line, 45);
    }
  }
});

test("SyncTeX API resolves forward & reverse jumps on 14-page manuscript (or multi-page fallback)", async (t) => {
  const tectonic = await probeBinary("tectonic");
  if (!tectonic.available) {
    t.skip("tectonic binary not installed");
    return;
  }

  const realPaperDir = "C:\\Users\\mvk80\\OneDrive\\Desktop\\tjeecs-blind-manuscript-upload";
  let hasRealPaper = false;
  try {
    await fs.access(path.join(realPaperDir, "fmg_audit_tjeecs.tex"));
    hasRealPaper = true;
  } catch {
    hasRealPaper = false;
  }

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-synctex-"));
  try {
    let entryFile = "multipage.tex";
    let earlyLine = 4;
    let lateLine = 10;

    if (hasRealPaper) {
      await fs.cp(realPaperDir, ws, { recursive: true });
      entryFile = "fmg_audit_tjeecs.tex";
      earlyLine = 18;
      lateLine = 210;
    } else {
      await fs.writeFile(
        path.join(ws, entryFile),
        [
          "\\documentclass{article}",
          "\\begin{document}",
          "\\section{Page One}",
          "Early paragraph on page one.",
          "\\newpage",
          "\\newpage",
          "\\section{Page Three}",
          "Later paragraph on page three.",
          "\\end{document}",
        ].join("\n"),
        "utf8"
      );
      earlyLine = 4;
      lateLine = 8;
    }

    await withServer({ projectRoot: ws }, async (base) => {
      const compRes = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: entryFile }),
      });
      assert.equal(compRes.status, 200);
      assert.equal(compRes.headers.get("x-synctex-available"), "1");

      const earlyFwdRes = await fetch(`${base}/api/synctex/forward`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: entryFile, line: earlyLine }),
      });
      const earlyFwd = (await earlyFwdRes.json()) as { found: boolean; page?: number };
      assert.equal(earlyFwd.found, true);

      const lateFwdRes = await fetch(`${base}/api/synctex/forward`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: entryFile, line: lateLine }),
      });
      const lateFwd = (await lateFwdRes.json()) as {
        found: boolean;
        page: number;
        xPt: number;
        yPt: number;
      };
      assert.equal(lateFwd.found, true);
      assert(lateFwd.page > (earlyFwd.page || 1), `Expected later line on later page, got ${lateFwd.page}`);

      const revRes = await fetch(`${base}/api/synctex/reverse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ page: lateFwd.page, xPt: lateFwd.xPt + 4, yPt: lateFwd.yPt + 4 }),
      });
      const rev = (await revRes.json()) as { found: boolean; file: string; line: number };
      assert.equal(rev.found, true);
      assert.equal(rev.file, entryFile);
      assert(Math.abs(rev.line - lateLine) <= 10, `Expected reverse line near ${lateLine}, got ${rev.line}`);
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("parseTexDiagnostics handles Windows drive paths, staging normalization, columns, and missing braces", () => {
  const stageDir = "C:\\Users\\demo\\AppData\\Local\\Temp\\paperforge-tex-abc\\src";
  const winLog = [
    "warning: C:\\Users\\demo\\AppData\\Local\\Temp\\paperforge-tex-abc\\src\\sections\\intro.tex:9:3: Underfull \\hbox (badness 10000)",
    "error: C:\\Users\\demo\\AppData\\Local\\Temp\\paperforge-tex-abc\\src\\main.tex:18:12: Missing } inserted.",
    "! File ended while scanning use of \\section.",
    "error: ./refs.bib: Empty bibliography",
  ].join("\n");

  const diags = parseTexDiagnostics(winLog, "main.tex", stageDir);
  assert.equal(diags.length, 4);
  assert.equal(diags[0].severity, "error");
  assert.equal(diags[0].file, "main.tex");
  assert.equal(diags[0].line, 18);
  assert.equal(diags[0].message, "Missing } inserted.");
  assert.equal(diags[1].severity, "error");
  assert.equal(diags[1].line, null);
  assert(diags[1].message.includes("File ended while scanning"));
  assert.equal(diags[2].severity, "error");
  assert.equal(diags[2].line, null);
  assert.equal(diags[2].file, "refs.bib");
  assert.equal(diags[3].severity, "warning");
  assert.equal(diags[3].file, "sections/intro.tex");
  assert.equal(diags[3].line, 9);
});

test("File API handles edge cases: directory read 400, missing read 404, ADS colon 403, bad PUT payload 400, rename 404", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-file-edge-"));
  try {
    await ensureStarterProject(ws);
    await fs.mkdir(path.join(ws, "sections"), { recursive: true });

    await withServer({ projectRoot: ws }, async (base) => {
      // Directory path read returns 400 instead of 500 EISDIR
      const dirGet = await fetch(`${base}/api/project/file?path=sections`);
      assert.equal(dirGet.status, 400);

      // Non-existent file read returns 404
      const missingGet = await fetch(`${base}/api/project/file?path=sections/nope.tex`);
      assert.equal(missingGet.status, 404);

      // Colon / Windows ADS escape rejected with 403
      const adsGet = await fetch(`${base}/api/project/file?path=main.tex::$DATA`);
      assert.equal(adsGet.status, 403);

      // Malformed PUT content type rejected with 400
      const badPut = await fetch(`${base}/api/project/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "main.tex", content: 12345 }),
      });
      assert.equal(badPut.status, 400);

      // Rename non-existent source returns 404
      const renMissing = await fetch(`${base}/api/project/file/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPath: "missing.tex", newPath: "other.tex" }),
      });
      assert.equal(renMissing.status, 404);
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Git API initializes new projects, commits changes, shows diffs, and restores old versions cleanly", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-git-"));
  try {
    await ensureStarterProject(ws);
    await fs.access(path.join(ws, ".git"));
    await fs.access(path.join(ws, ".gitignore"));

    await withServer({ projectRoot: ws }, async (base) => {
      const s0Res = await fetch(`${base}/api/git/status`);
      assert.equal(s0Res.status, 200);
      const s0 = (await s0Res.json()) as {
        available: boolean;
        isRepo: boolean;
        changedFiles: Array<{ path: string }>;
        commits: Array<{ hash: string; message: string }>;
      };
      assert.equal(s0.available, true);
      assert.equal(s0.isRepo, true);
      assert(s0.changedFiles.length >= 1);

      // Empty commit message rejected with 400
      const emptyCommit = await fetch(`${base}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "   " }),
      });
      assert.equal(emptyCommit.status, 400);

      // Commit v1
      const c1Res = await fetch(`${base}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Initial draft v1" }),
      });
      assert.equal(c1Res.status, 200);
      const c1 = (await c1Res.json()) as { committed: boolean; hash: string };
      assert.equal(c1.committed, true);
      const v1Content = await fs.readFile(path.join(ws, "main.tex"), "utf8");

      // Edit main.tex and add a split file, then commit v2
      await fetch(`${base}/api/project/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "main.tex", content: "\\documentclass{article}\\begin{document}V2 Body\\end{document}\n" }),
      });
      await fetch(`${base}/api/project/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "sections/extra.tex", content: "\\section{Extra}\n" }),
      });
      const c2Res = await fetch(`${base}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Add extra section in v2" }),
      });
      assert.equal(c2Res.status, 200);
      const c2 = (await c2Res.json()) as { committed: boolean; hash: string; status: { commits: Array<{ hash: string; message: string }> } };
      assert.equal(c2.committed, true);
      assert.equal(c2.status.commits.length, 2);

      // Diff view for v2 contains added Extra section
      const diffRes = await fetch(`${base}/api/git/diff?hash=${c2.hash}`);
      assert.equal(diffRes.status, 200);
      const diffData = (await diffRes.json()) as { diff: string };
      assert(diffData.diff.includes("V2 Body"));
      assert(diffData.diff.includes("sections/extra.tex"));

      // Invalid commit hash rejected with 400 on diff & restore
      const badDiff = await fetch(`${base}/api/git/diff?hash=--bad-ref`);
      assert.equal(badDiff.status, 400);
      const badRestore = await fetch(`${base}/api/git/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hash: "HEAD;rm -rf /" }),
      });
      assert.equal(badRestore.status, 400);

      // Restore v1 cleanly and verify extra.tex removed + main.tex restored
      const restRes = await fetch(`${base}/api/git/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hash: c1.hash }),
      });
      assert.equal(restRes.status, 200);
      const restored = (await restRes.json()) as { files: string[]; status: { branch: string } };
      const restoredMain = (await fs.readFile(path.join(ws, "main.tex"), "utf8")).replace(/\r\n/g, "\n");
      assert.equal(restoredMain, v1Content.replace(/\r\n/g, "\n"));
      assert(!restored.files.includes("sections/extra.tex"));
      assert.notEqual(restored.status.branch, "HEAD");
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Static build serving sets JavaScript MIME type for .mjs PDF.js workers", async () => {
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-stat-ws-"));
  const statDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-stat-dir-"));
  try {
    await ensureStarterProject(ws);
    await fs.mkdir(path.join(statDir, "assets"), { recursive: true });
    await fs.writeFile(path.join(statDir, "assets", "pdf.worker.min.mjs"), "export default {};", "utf8");

    await withServer({ projectRoot: ws, staticDir: statDir }, async (base) => {
      const mjsRes = await fetch(`${base}/assets/pdf.worker.min.mjs`);
      assert.equal(mjsRes.status, 200);
      assert.equal(mjsRes.headers.get("content-type"), "application/javascript; charset=utf-8");
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(statDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Server enforces compile timeout on infinite TeX loop and returns timeout diagnostic", async () => {
  assert.equal(MAX_COMPILE_TIMEOUT_MS, 60_000);
  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-timeout-"));
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-timeout-bin-"));
  try {
    await fs.writeFile(
      path.join(ws, "loop.tex"),
      "\\documentclass{article}\n\\begin{document}\n\\loop\\iftrue\\repeat\n\\end{document}\n",
      "utf8"
    );

    const tectonicProbe = await probeBinary("tectonic");
    const slowScript = path.join(binDir, "hang-tectonic.mjs");
    if (!tectonicProbe.available) {
      await fs.writeFile(slowScript, "setTimeout(() => {}, 30_000);\n", "utf8");
    }

    await withServer(
      {
        projectRoot: ws,
        compileTimeoutMs: 1200,
        tectonicBin: tectonicProbe.available ? "tectonic" : process.execPath,
        tectonicPrefixArgs: tectonicProbe.available ? [] : [slowScript],
      },
      async (base) => {
        const startedAt = Date.now();
        const res = await fetch(`${base}/api/compile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entry: "loop.tex" }),
        });
        const elapsed = Date.now() - startedAt;

        assert.equal(res.status, 422);
        const body = (await res.json()) as {
          ok: boolean;
          diagnostics: Array<{ file: string; line: number | null; severity: string; message: string }>;
        };
        assert.equal(body.ok, false);
        assert.equal(body.diagnostics[0]?.message, "Compile timed out");
        assert.equal(body.diagnostics[0]?.severity, "error");
        assert.equal(body.diagnostics[0]?.file, "loop.tex");
        assert(elapsed < 10_000, `Expected timeout within configured limit, took ${elapsed}ms`);
      }
    );
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(binDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Server blocks cross-site Sec-Fetch-Site, non-JSON bodies, unconfined /api/project/open, and bursts", async () => {
  assert.equal(isLoopbackRequest("127.0.0.1:4311", "http://127.0.0.1:5173", "cross-site"), false);
  assert.equal(isLoopbackRequest("127.0.0.1:4311", "http://127.0.0.1:5173", "same-site"), true);

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-open-confin-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "pf-open-outside-"));
  try {
    await ensureStarterProject(ws);
    await withServer(
      { projectRoot: ws, allowedOpenRoots: [ws], heavyRateLimitPerMin: 2 },
      async (base) => {
        const crossSite = await fetch(`${base}/api/health`, {
          headers: { "Sec-Fetch-Site": "cross-site" },
        });
        assert.equal(crossSite.status, 403);

        const textPlain = await fetch(`${base}/api/project/open`, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify({ path: outside }),
        });
        assert.equal(textPlain.status, 400);

        const rootReject = await fetch(`${base}/api/project/open`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: path.parse(ws).root }),
        });
        assert.equal(rootReject.status, 403);

        const outsideReject = await fetch(`${base}/api/project/open`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: outside }),
        });
        assert.equal(outsideReject.status, 403);

        // Two compile/export requests succeed (or 503 if binary absent), third is rate-limited 429
        for (let i = 0; i < 2; i++) {
          const r = await fetch(`${base}/api/compile`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ entry: "main.tex" }),
          });
          assert.notEqual(r.status, 429);
        }
        const limited = await fetch(`${base}/api/compile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entry: "main.tex" }),
        });
        assert.equal(limited.status, 429);
      }
    );
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("Multi-engine CompilerDriver enforces no-shell-escape, validates /api/compile engine, and falls back in auto mode", async () => {
  assert.ok(buildEngineArgs("tectonic", "/tmp/out", "/tmp/src/main.tex").includes("--untrusted"));
  for (const eng of ["pdflatex", "xelatex", "lualatex"] as const) {
    const args = buildEngineArgs(eng, "/tmp/out", "/tmp/src/main.tex");
    assert.ok(args.includes("-no-shell-escape"), `${eng} must include -no-shell-escape`);
    assert.ok(args.includes("-synctex=1"), `${eng} must include -synctex=1`);
  }

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-engine-ws-"));
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "pf-engine-bin-"));
  try {
    await fs.writeFile(path.join(ws, "main.tex"), "\\documentclass{article}\\begin{document}Hi\\end{document}\n", "utf8");
    const failTec = path.join(binDir, "fail-tec.mjs");
    const okPdf = path.join(binDir, "ok-pdf.mjs");

    await fs.writeFile(
      failTec,
      `if (process.argv.includes("--version")) { console.log("tectonic 0.17.0"); process.exit(0); }\nconsole.error("! LaTeX Error: File times.sty not found.");\nprocess.exit(1);\n`,
      "utf8"
    );
    await fs.writeFile(
      okPdf,
      `import fs from "node:fs"; import path from "node:path";\nif (process.argv.includes("--version")) { console.log("pdfTeX 3.14159265"); process.exit(0); }\nconst outArg = process.argv.find((a) => a.startsWith("-output-directory="));\nconst outDir = outArg.slice("-output-directory=".length);\nfs.writeFileSync(path.join(outDir, "main.pdf"), "%PDF-1.4 mock\\n");\n`,
      "utf8"
    );

    const fallbackResult = await compileLatexProject({
      projectRoot: ws,
      entryFile: "main.tex",
      engine: "auto",
      engineBins: { tectonic: process.execPath, pdflatex: process.execPath },
      enginePrefixArgs: { tectonic: [failTec], pdflatex: [okPdf] },
    });
    assert.equal(fallbackResult.ok, true);
    assert.equal(fallbackResult.engine, "pdflatex");

    await withServer({ projectRoot: ws }, async (base) => {
      const h = (await (await fetch(`${base}/api/health`)).json()) as { engines?: Record<string, { available: boolean }> };
      assert.ok(h.engines && "tectonic" in h.engines && "pdflatex" in h.engines && "xelatex" in h.engines && "lualatex" in h.engines);

      const badEngine = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: "main.tex", engine: "rubber" }),
      });
      assert.equal(badEngine.status, 400);
    });
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    await fs.rm(binDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
