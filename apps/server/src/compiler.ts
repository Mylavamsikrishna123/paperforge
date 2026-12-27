import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { prepareLatexForDocx } from "./docxPrep.ts";
import { findUnclosedBraceLine, parseTexDiagnostics, type CompileDiagnostic, type DiagnosticSeverity } from "./logParser.ts";
import { safeResolveInside } from "./security.ts";
import { parseSyncTexContent, type SyncTexIndex } from "./synctex.ts";

export { parseTexDiagnostics, type CompileDiagnostic, type DiagnosticSeverity };

const execFileAsync = promisify(execFile);

export interface BinaryStatus {
  available: boolean;
  version: string | null;
  path?: string;
}

const WINDOWS_FALLBACKS: Record<string, string[]> = {
  tectonic: [
    path.join(process.env.LOCALAPPDATA || "", "PaperForge", "bin", "tectonic.exe"),
    path.join(process.env.USERPROFILE || "", ".cargo", "bin", "tectonic.exe"),
  ],
  pandoc: [
    path.join(process.env.LOCALAPPDATA || "", "Pandoc", "pandoc.exe"),
    "C:\\Program Files\\Pandoc\\pandoc.exe",
    path.join(process.env.LOCALAPPDATA || "", "PaperForge", "bin", "pandoc.exe"),
  ],
};

async function findFallbackBinary(name: string): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const list = WINDOWS_FALLBACKS[name] || [];
  for (const candidate of list) {
    if (!candidate || candidate === ".exe") continue;
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Continue scanning
    }
  }
  return null;
}

async function resolveExecutable(defaultName: string, override?: string): Promise<string> {
  if (override && override !== defaultName) return override;
  try {
    await execFileAsync(defaultName, ["--version"], { timeout: 4000, windowsHide: true });
    return defaultName;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      const fb = await findFallbackBinary(defaultName);
      if (fb) return fb;
    }
    return defaultName;
  }
}

export async function probeBinary(command: string, override?: string): Promise<BinaryStatus> {
  const bin = await resolveExecutable(command, override);
  try {
    const { stdout, stderr } = await execFileAsync(bin, ["--version"], {
      timeout: 5000,
      windowsHide: true,
    });
    const firstLine = (stdout || stderr).split(/\r?\n/)[0]?.trim() || "installed";
    return { available: true, version: firstLine, path: bin };
  } catch {
    return { available: false, version: null };
  }
}

export interface CompileResult {
  ok: boolean;
  aborted?: boolean;
  missingBinary?: string;
  durationMs: number;
  pdf?: Buffer;
  synctex?: SyncTexIndex;
  log: string;
  diagnostics: CompileDiagnostic[];
}

export const MAX_COMPILE_TIMEOUT_MS = 60_000;
export const MAX_STAGE_BYTES = 50 * 1024 * 1024;
export const MAX_COMPILE_PDF_BYTES = 50 * 1024 * 1024;
const STAGE_SKIPPED_DIRS = new Set(["node_modules", ".git", "dist", "build", ".vite"]);
const TEX_SCAN_EXTS = new Set([".tex", ".cls", ".sty"]);

function stripTexLineComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "%") {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && line[j] === "\\"; j--) backslashes++;
      if (backslashes % 2 === 0) return line.slice(0, i);
    }
  }
  return line;
}

function isUnsafeTexTarget(rawTarget: string): boolean {
  const target = rawTarget.trim().replace(/^['"]|['"]$/g, "");
  if (!target || target.startsWith("\\") || target.startsWith("#")) return false;
  const normalized = target.replace(/\\/g, "/");
  if (normalized.includes("\0") || normalized.startsWith("/") || normalized.startsWith("~") || /^[A-Za-z]:/.test(normalized)) {
    return true;
  }
  return normalized.split("/").some((seg) => seg === "..");
}

function pushUniqueDiagnostic(list: CompileDiagnostic[], diag: CompileDiagnostic): void {
  const exists = list.some(
    (d) => d.file === diag.file && d.line === diag.line && d.severity === diag.severity && d.message === diag.message
  );
  if (!exists) list.push(diag);
}

/**
 * Scan TeX sources for shell-escape (`\write18`) or host-filesystem escapes before compilation.
 */
export function scanTexSecurity(relFile: string, content: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = content.split(/\r?\n/);
  const includeRe = /\\(?:input|include|includegraphics(?:\s*\[[^\]]*\])?|bibliography|lstinputlisting(?:\s*\[[^\]]*\])?|verbatiminput)(?![A-Za-z@])\s*(?:\{([^}]+)\}|([^\s%{}]+))/g;
  const streamRe = /\\open(?:in|out)(?![A-Za-z@])[^\n=]*=\s*(?:\{([^}]+)\}|([^\s%{}]+))/g;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const code = stripTexLineComment(rawLine);
    if (!code) continue;
    const lineNo = idx + 1;

    if (/\\write\s*18(?![0-9])/.test(code)) {
      pushUniqueDiagnostic(diagnostics, {
        file: relFile,
        line: lineNo,
        column: 1,
        severity: "error",
        message: "Security policy: \\write18 shell-escape is disabled.",
        raw: rawLine,
      });
    }

    for (const re of [includeRe, streamRe]) {
      re.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = re.exec(code)) !== null) {
        const rawTarget = (match[1] ?? match[2] ?? "").trim();
        if (!rawTarget) continue;
        // Handle comma-separated lists (e.g. \bibliography{a,b})
        for (const item of rawTarget.split(",")) {
          if (isUnsafeTexTarget(item)) {
            pushUniqueDiagnostic(diagnostics, {
              file: relFile,
              line: lineNo,
              column: 1,
              severity: "error",
              message: `Security policy: external or traversal path rejected (${item.trim()}).`,
              raw: rawLine,
            });
          }
        }
      }
    }
  }
  return diagnostics;
}

async function stageProjectDirectory(
  sourceDir: string,
  destDir: string,
  relDir = "",
  state: { bytes: number; diagnostics: CompileDiagnostic[]; files: string[] } = {
    bytes: 0,
    diagnostics: [],
    files: [],
  }
): Promise<{ bytes: number; diagnostics: CompileDiagnostic[]; files: string[] }> {
  const curSrc = relDir ? path.join(sourceDir, relDir) : sourceDir;
  const entries = await fs.readdir(curSrc, { withFileTypes: true });
  await fs.mkdir(relDir ? path.join(destDir, relDir) : destDir, { recursive: true });

  for (const entry of entries) {
    if (entry.name.startsWith(".") || STAGE_SKIPPED_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    const srcPath = path.join(curSrc, entry.name);
    const dstPath = path.join(destDir, ...rel.split("/"));

    if (entry.isDirectory()) {
      await stageProjectDirectory(sourceDir, destDir, rel, state);
    } else if (entry.isFile()) {
      const st = await fs.stat(srcPath);
      state.bytes += st.size;
      if (state.bytes > MAX_STAGE_BYTES) {
        throw new Error(`Security policy: workspace staging size exceeds ${MAX_STAGE_BYTES} bytes.`);
      }
      const data = await fs.readFile(srcPath);
      if (TEX_SCAN_EXTS.has(path.extname(entry.name).toLowerCase())) {
        state.diagnostics.push(...scanTexSecurity(rel, data.toString("utf8")));
      }
      await fs.writeFile(dstPath, data);
      state.files.push(rel);
    }
  }
  return state;
}

export async function compileLatexProject(options: {
  projectRoot: string;
  entryFile: string;
  tectonicBin?: string;
  tectonicPrefixArgs?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<CompileResult> {
  const started = Date.now();
  const bin = await resolveExecutable("tectonic", options.tectonicBin);
  const prefixArgs = options.tectonicPrefixArgs || [];
  await safeResolveInside(options.projectRoot, options.entryFile);

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "paperforge-tex-"));
  const stageDir = path.join(workDir, "src");
  const outDir = path.join(workDir, "out");
  await fs.mkdir(outDir, { recursive: true });
  const stem = path.basename(options.entryFile, path.extname(options.entryFile));
  const readKeptTexLog = async () => fs.readFile(path.join(outDir, `${stem}.log`), "utf8").catch(() => "");
  const effectiveTimeoutMs = options.timeoutMs ?? MAX_COMPILE_TIMEOUT_MS;

  try {
    const staged = await stageProjectDirectory(options.projectRoot, stageDir);
    if (staged.diagnostics.length > 0) {
      return {
        ok: false,
        durationMs: Date.now() - started,
        log: staged.diagnostics.map((d) => `error: ${d.file}:${d.line ?? 1}: ${d.message}`).join("\n"),
        diagnostics: staged.diagnostics,
      };
    }

    const stagedEntry = await safeResolveInside(stageDir, options.entryFile);
    const { stdout, stderr } = await execFileAsync(
      bin,
      [...prefixArgs, "--untrusted", "--synctex", "--keep-logs", "--outdir", outDir, stagedEntry],
      {
        cwd: stageDir,
        timeout: effectiveTimeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        signal: options.signal,
        windowsHide: true,
      }
    );

    const cliOut = [stdout, stderr].filter(Boolean).join("\n");
    const texLog = await readKeptTexLog();
    const combinedLog = [cliOut, texLog].filter(Boolean).join("\n");
    const pdfName = `${stem}.pdf`;
    const pdfPath = path.join(outDir, pdfName);
    const pdf = await fs.readFile(pdfPath);
    if (pdf.length > MAX_COMPILE_PDF_BYTES) {
      throw new Error(`Security policy: compiled PDF exceeds ${MAX_COMPILE_PDF_BYTES} bytes.`);
    }

    let synctex: SyncTexIndex | undefined;
    try {
      const gzData = await fs.readFile(path.join(outDir, `${stem}.synctex.gz`));
      const synctexText = zlib.gunzipSync(gzData).toString("utf8");
      synctex = parseSyncTexContent(synctexText, stageDir, options.entryFile);
    } catch {
      try {
        const rawText = await fs.readFile(path.join(outDir, `${stem}.synctex`), "utf8");
        synctex = parseSyncTexContent(rawText, stageDir, options.entryFile);
      } catch {
        // SyncTeX output absent (e.g. non-SyncTeX mock binary); leave undefined
      }
    }

    return {
      ok: true,
      durationMs: Date.now() - started,
      pdf,
      synctex,
      log: combinedLog,
      diagnostics: parseTexDiagnostics(combinedLog, options.entryFile, stageDir),
    };
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      killed?: boolean;
      signal?: NodeJS.Signals | null;
    };
    const durationMs = Date.now() - started;

    if (nodeErr.name === "AbortError" || nodeErr.code === "ABORT_ERR" || options.signal?.aborted) {
      return {
        ok: false,
        aborted: true,
        durationMs,
        log: "Compile canceled.",
        diagnostics: [],
      };
    }

    if (nodeErr.killed && (nodeErr.signal === "SIGTERM" || nodeErr.signal === "SIGKILL")) {
      const secs = Math.round(effectiveTimeoutMs / 1000);
      return {
        ok: false,
        durationMs,
        log: `Compile timed out after ${secs}s.`,
        diagnostics: [
          {
            file: options.entryFile,
            line: null,
            column: 1,
            severity: "error",
            message: "Compile timed out",
            raw: `Compile timed out after ${secs}s (limit ${effectiveTimeoutMs} ms).`,
          },
        ],
      };
    }

    if (nodeErr.code === "ENOENT") {
      return {
        ok: false,
        missingBinary: "tectonic",
        durationMs,
        log: `Tectonic binary '${bin}' was not found on PATH.`,
        diagnostics: [
          {
            file: options.entryFile,
            line: 1,
            column: 1,
            severity: "error",
            message: "Tectonic is not installed or not on PATH. Install tectonic or run PaperForge with Docker.",
            raw: `Tectonic binary '${bin}' was not found on PATH.`,
          },
        ],
      };
    }

    const streams = [nodeErr.stdout, nodeErr.stderr].filter(Boolean).join("\n");
    const texLog = await readKeptTexLog();
    const combinedLog = [streams, texLog].filter(Boolean).join("\n") || nodeErr.message || "";
    const parsed = parseTexDiagnostics(combinedLog, options.entryFile, stageDir);

    // Enrich EOF brace errors (`! File ended while scanning`) when TeX omits `l.<N>`
    for (const d of parsed) {
      if (d.severity === "error" && d.line === null && /File ended while scanning|Runaway argument/i.test(d.message)) {
        try {
          const targetPath = await safeResolveInside(stageDir, d.file);
          const unclosedLine = findUnclosedBraceLine(await fs.readFile(targetPath, "utf8"));
          if (unclosedLine !== null) d.line = unclosedLine;
        } catch {
          // Leave line: null if file is unreadable or outside stageDir
        }
      }
    }
    if (!parsed.some((d) => d.severity === "error")) {
      const errorLine =
        combinedLog
          .split(/\r?\n/)
          .find((l) => /^error:|^!|\bfatal\b|\bfailed\b/i.test(l.trim()))
          ?.trim() || "LaTeX compilation failed — check compiler log for details.";
      parsed.unshift({
        file: options.entryFile,
        line: null,
        column: 1,
        severity: "error",
        message: errorLine,
        raw: errorLine,
      });
    }

    return {
      ok: false,
      durationMs,
      log: combinedLog,
      diagnostics: parsed,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 }).catch(() => {});
  }
}

export interface DocxExportResult {
  ok: boolean;
  missingBinary?: string;
  durationMs: number;
  docx?: Buffer;
  filename?: string;
  log: string;
}

async function resolveBibliographyPaths(projectRoot: string, entryTex: string): Promise<string[]> {
  const tex = entryTex.split(/\r?\n/).map(stripTexLineComment).join("\n");
  const paths = new Set<string>();
  for (const match of tex.matchAll(/\\bibliography\s*\{([^}]+)\}/g)) {
    for (const item of match[1].split(",")) {
      const rawName = item.trim();
      if (!rawName) continue;
      const candidateName = /\.bib$/i.test(rawName) ? rawName : `${rawName}.bib`;
      try {
        const absBib = await safeResolveInside(projectRoot, candidateName);
        if ((await fs.stat(absBib)).isFile()) paths.add(absBib);
      } catch {
        // A missing source must not hide later entries in the list.
      }
    }
  }
  if (paths.size) return [...paths];

  // Preserve the single-file fallback when no declared source resolves.
  try {
    const entries = await fs.readdir(projectRoot, { withFileTypes: true });
    const firstBib = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith(".bib"));
    if (firstBib) {
      return [await safeResolveInside(projectRoot, firstBib.name)];
    }
  } catch {
    // Ignore missing bibliography
  }
  return [];
}

export async function exportDocxProject(options: {
  projectRoot: string;
  entryFile: string;
  pandocBin?: string;
  pandocPrefixArgs?: string[];
  referenceDocxPath?: string;
  timeoutMs?: number;
}): Promise<DocxExportResult> {
  const started = Date.now();
  const bin = await resolveExecutable("pandoc", options.pandocBin);
  const prefixArgs = options.pandocPrefixArgs || [];
  const absEntry = await safeResolveInside(options.projectRoot, options.entryFile);
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "paperforge-docx-"));
  const stageDir = path.join(workDir, "src");
  const outDir = path.join(workDir, "out");
  await fs.mkdir(outDir, { recursive: true });

  const stem = path.basename(absEntry, path.extname(absEntry));
  const outDocx = path.join(outDir, `${stem}.docx`);

  try {
    const staged = await stageProjectDirectory(options.projectRoot, stageDir);
    if (staged.diagnostics.length > 0) {
      return {
        ok: false,
        durationMs: Date.now() - started,
        log: staged.diagnostics.map((d) => `${d.file}:${d.line}: ${d.message}`).join("\n"),
      };
    }

    const preparedEntryPath = await prepareLatexForDocx(stageDir, options.entryFile, staged.files);
    const preparedText = await fs.readFile(preparedEntryPath, "utf8");
    const hasEmbeddableImages = staged.files.some((f) => /\.(?:png|jpe?g|gif|webp)$/i.test(f));

    const args = [
      ...prefixArgs,
      preparedEntryPath,
      "-f",
      "latex",
      "-t",
      "docx",
      ...(hasEmbeddableImages ? [] : ["--sandbox"]),
      `--resource-path=${stageDir}`,
      "-o",
      outDocx,
    ];

    const defaultRefDoc =
      options.referenceDocxPath || path.resolve(import.meta.dirname, "../../../templates/reference.docx");
    try {
      await fs.access(defaultRefDoc);
      args.push(`--reference-doc=${defaultRefDoc}`);
    } catch {
      // Fall back to Pandoc default reference template if missing
    }

    const bibliographies = await resolveBibliographyPaths(stageDir, preparedText);
    if (bibliographies.length) {
      args.push("--citeproc");
      for (const file of bibliographies) args.push(`--bibliography=${file}`);
    }

    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: stageDir,
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    const docx = await fs.readFile(outDocx);
    return {
      ok: true,
      durationMs: Date.now() - started,
      docx,
      filename: `${stem}.docx`,
      log: [stdout, stderr].filter(Boolean).join("\n"),
    };
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      killed?: boolean;
      signal?: NodeJS.Signals | null;
    };
    const durationMs = Date.now() - started;
    if (nodeErr.code === "ENOENT") {
      return {
        ok: false,
        missingBinary: "pandoc",
        durationMs,
        log: `Pandoc binary '${bin}' was not found on PATH. Install pandoc or run PaperForge via Docker.`,
      };
    }
    return {
      ok: false,
      durationMs,
      log: [nodeErr.stderr, nodeErr.stdout, nodeErr.message].filter(Boolean).join("\n"),
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 30 }).catch(() => {});
  }
}
