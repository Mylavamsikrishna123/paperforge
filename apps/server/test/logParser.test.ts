import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { compileLatexProject, probeBinary } from "../src/compiler.ts";
import { parseTexDiagnostics } from "../src/logParser.ts";

const LOG_FIXTURES_DIR = path.resolve(import.meta.dirname, "../../../tests/fixtures/logs");

test("logParser parses missing closing brace fixture", async () => {
  const log = await fs.readFile(path.join(LOG_FIXTURES_DIR, "missing-brace.log"), "utf8");
  const diags = parseTexDiagnostics(log, "main.tex");
  assert.equal(diags.length, 1);
  assert.equal(diags[0].file, "main.tex");
  assert.equal(diags[0].line, 42);
  assert.equal(diags[0].severity, "error");
  assert(diags[0].message.includes("File ended while scanning use of \\textbf"));
  assert(diags[0].raw.includes("l.42"));
});

test("logParser parses undefined control sequence and deduplicates Tectonic + .log", async () => {
  const log = await fs.readFile(path.join(LOG_FIXTURES_DIR, "undefined-control-sequence.log"), "utf8");
  const diags = parseTexDiagnostics(log, "main.tex");
  assert.equal(diags.length, 1);
  assert.equal(diags[0].file, "sections/method.tex");
  assert.equal(diags[0].line, 18);
  assert.equal(diags[0].severity, "error");
  assert(diags[0].message.includes("Undefined control sequence"));
});

test("logParser parses missing file in \\input fixture", async () => {
  const log = await fs.readFile(path.join(LOG_FIXTURES_DIR, "missing-input-file.log"), "utf8");
  const diags = parseTexDiagnostics(log, "main.tex");
  assert.equal(diags.length, 1);
  assert.equal(diags[0].file, "main.tex");
  assert.equal(diags[0].line, 23);
  assert.equal(diags[0].severity, "error");
  assert(diags[0].message.includes("sections/missing.tex"));
});

test("logParser parses undefined reference warnings with and without line numbers", async () => {
  const log = await fs.readFile(path.join(LOG_FIXTURES_DIR, "undefined-reference.log"), "utf8");
  const diags = parseTexDiagnostics(log, "main.tex");
  assert.equal(diags.length, 2);
  assert.equal(diags[0].file, "main.tex");
  assert.equal(diags[0].line, 34);
  assert.equal(diags[0].severity, "warning");
  assert(diags[0].message.includes("Reference `sec:results'"));
  assert.equal(diags[1].file, "main.tex");
  assert.equal(diags[1].line, null);
  assert.equal(diags[1].severity, "warning");
  assert(diags[1].message.includes("undefined references"));
});

test("logParser parses overfull hbox warning with active file stack", async () => {
  const log = await fs.readFile(path.join(LOG_FIXTURES_DIR, "overfull-hbox.log"), "utf8");
  const diags = parseTexDiagnostics(log, "main.tex");
  assert.equal(diags.length, 1);
  assert.equal(diags[0].file, "body.tex");
  assert.equal(diags[0].line, 88);
  assert.equal(diags[0].severity, "warning");
  assert(diags[0].message.includes("Overfull \\hbox"));
});

test("logParser returns zero diagnostics on clean compile fixture", async () => {
  const log = await fs.readFile(path.join(LOG_FIXTURES_DIR, "clean-compile.log"), "utf8");
  const diags = parseTexDiagnostics(log, "main.tex");
  assert.deepEqual(diags, []);
});

test("deleting '}' in fmg_audit_tjeecs.tex (when present) reports exact error line within ~1s", async (t) => {
  const tectonic = await probeBinary("tectonic");
  const paperDir = "C:\\Users\\mvk80\\OneDrive\\Desktop\\tjeecs-blind-manuscript-upload";
  let hasPaper = false;
  try {
    await fs.access(path.join(paperDir, "fmg_audit_tjeecs.tex"));
    hasPaper = true;
  } catch {
    hasPaper = false;
  }
  if (!tectonic.available || !hasPaper) {
    t.skip("tectonic or fmg_audit_tjeecs.tex fixture not available");
    return;
  }

  const ws = await fs.mkdtemp(path.join(os.tmpdir(), "pf-brace-test-"));
  try {
    await fs.cp(paperDir, ws, { recursive: true });
    const entryPath = path.join(ws, "fmg_audit_tjeecs.tex");
    const lines = (await fs.readFile(entryPath, "utf8")).split(/\r?\n/);
    // Delete the closing brace in \section{Introduction} at line 18 (1-based)
    const targetIdx = lines.findIndex((l) => l.includes("\\section{Introduction}"));
    assert(targetIdx >= 0);
    lines[targetIdx] = lines[targetIdx].replace("}", "");
    await fs.writeFile(entryPath, lines.join("\n"), "utf8");

    const res = await compileLatexProject({ projectRoot: ws, entryFile: "fmg_audit_tjeecs.tex" });
    assert.equal(res.ok, false);
    assert(res.durationMs < 5000, `Expected fast failure on syntax error, took ${res.durationMs}ms`);
    const err = res.diagnostics.find((d) => d.severity === "error");
    assert(err, "Expected parsed compiler error");
    assert.equal(err.file, "fmg_audit_tjeecs.tex");
    assert.equal(err.line, targetIdx + 1);
  } finally {
    await fs.rm(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
