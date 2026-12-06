import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { safeResolveInside } from "./security.ts";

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

/**
 * Parse Tectonic / TeX CLI output into structured editor diagnostics.
 */
export interface CompileDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  message: string;
}

export interface CompileResult {
  ok: boolean;
  aborted?: boolean;
  missingBinary?: string;
  durationMs: number;
  pdf?: Buffer;
  log: string;
  diagnostics: CompileDiagnostic[];
}

function pushUniqueDiagnostic(list: CompileDiagnostic[], diag: CompileDiagnostic): void {
  const exists = list.some(
    (d) => d.file === diag.file && d.line === diag.line && d.severity === diag.severity && d.message === diag.message
  );
  if (!exists) list.push(diag);
}

/**
 * Parse Tectonic / TeX CLI output into structured, deduplicated editor diagnostics.
 */
export function parseTexDiagnostics(logText: string, defaultFile: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = logText.split(/\r?\n/);

  const tectonicErrRe = /^(error|warning):\s+([^:\n]+):(\d+):(?:\d+:)?\s*(.+)$/i;
  const tectonicNoLineRe = /^(error|warning):\s+([^:\n]+\.(?:tex|bib|cls|sty)):\s*(.+)$/i;
  let pendingBangError: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const tm = tectonicErrRe.exec(line);
    if (tm) {
      pushUniqueDiagnostic(diagnostics, {
        file: tm[2].trim(),
        line: Math.max(1, Number(tm[3]) || 1),
        column: 1,
        severity: tm[1].toLowerCase() === "warning" ? "warning" : "error",
        message: tm[4].trim(),
      });
      pendingBangError = null;
      continue;
    }

    const nlm = tectonicNoLineRe.exec(line);
    if (nlm) {
      pushUniqueDiagnostic(diagnostics, {
        file: nlm[2].trim(),
        line: 1,
        column: 1,
        severity: nlm[1].toLowerCase() === "warning" ? "warning" : "error",
        message: nlm[3].trim(),
      });
      pendingBangError = null;
      continue;
    }

    if (line.startsWith("! ")) {
      pendingBangError = line.slice(2).trim();
      continue;
    }

    const lineNumMatch = /^l\.(\d+)\b(.*)$/.exec(line);
    if (lineNumMatch && pendingBangError) {
      const parsedLine = Math.max(1, Number(lineNumMatch[1]) || 1);
      const ctx = lineNumMatch[2].trim();
      const baseDup = diagnostics.some((d) => d.line === parsedLine && d.message === pendingBangError);
      if (!baseDup) {
        pushUniqueDiagnostic(diagnostics, {
          file: defaultFile,
          line: parsedLine,
          column: 1,
          severity: "error",
          message: ctx ? `${pendingBangError} (${ctx})` : pendingBangError,
        });
      }
      pendingBangError = null;
    }
  }

  if (pendingBangError) {
    pushUniqueDiagnostic(diagnostics, {
      file: defaultFile,
      line: 1,
      column: 1,
      severity: "error",
      message: pendingBangError,
    });
  }

  return diagnostics.sort((a, b) => (a.severity === b.severity ? a.line - b.line : a.severity === "error" ? -1 : 1));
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
  const absEntry = await safeResolveInside(options.projectRoot, options.entryFile);
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "paperforge-tex-"));

  try {
    const { stdout, stderr } = await execFileAsync(
      bin,
      [...prefixArgs, "--keep-logs", "--outdir", outDir, absEntry],
      {
        cwd: options.projectRoot,
        timeout: options.timeoutMs ?? 90_000,
        maxBuffer: 4 * 1024 * 1024,
        signal: options.signal,
        windowsHide: true,
      }
    );

    const log = [stdout, stderr].filter(Boolean).join("\n");
    const pdfName = `${path.basename(absEntry, path.extname(absEntry))}.pdf`;
    const pdfPath = path.join(outDir, pdfName);
    const pdf = await fs.readFile(pdfPath);

    return {
      ok: true,
      durationMs: Date.now() - started,
      pdf,
      log,
      diagnostics: parseTexDiagnostics(log, options.entryFile),
    };
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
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
          },
        ],
      };
    }

    const streams = [nodeErr.stdout, nodeErr.stderr].filter(Boolean).join("\n");
    const log = streams || nodeErr.message || "";
    const parsed = parseTexDiagnostics(log, options.entryFile);
    return {
      ok: false,
      durationMs,
      log,
      diagnostics: parsed.length
        ? parsed
        : [
            {
              file: options.entryFile,
              line: 1,
              column: 1,
              severity: "error",
              message: log.split(/\r?\n/).find((l) => l.trim()) || "LaTeX compilation failed.",
            },
          ],
    };
  } finally {
    await fs.rm(outDir, { recursive: true, force: true }).catch(() => {});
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

async function resolveBibliographyPath(projectRoot: string, entryTex: string): Promise<string | null> {
  const bibMatch = /\\bibliography\{([^}]+)\}/.exec(entryTex);
  if (bibMatch) {
    const rawName = bibMatch[1].split(",")[0]?.trim();
    if (rawName) {
      const candidateName = rawName.endsWith(".bib") ? rawName : `${rawName}.bib`;
      try {
        const absBib = await safeResolveInside(projectRoot, candidateName);
        await fs.access(absBib);
        return absBib;
      } catch {
        // Fall through to workspace scan
      }
    }
  }
  try {
    const entries = await fs.readdir(projectRoot, { withFileTypes: true });
    const firstBib = entries.find((e) => e.isFile() && e.name.toLowerCase().endsWith(".bib"));
    if (firstBib) {
      return await safeResolveInside(projectRoot, firstBib.name);
    }
  } catch {
    // Ignore missing bibliography
  }
  return null;
}

export async function exportDocxProject(options: {
  projectRoot: string;
  entryFile: string;
  pandocBin?: string;
  pandocPrefixArgs?: string[];
  timeoutMs?: number;
}): Promise<DocxExportResult> {
  const started = Date.now();
  const bin = await resolveExecutable("pandoc", options.pandocBin);
  const prefixArgs = options.pandocPrefixArgs || [];
  const absEntry = await safeResolveInside(options.projectRoot, options.entryFile);
  const entryText = await fs.readFile(absEntry, "utf8");
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "paperforge-docx-"));
  const stem = path.basename(absEntry, path.extname(absEntry));
  const outDocx = path.join(outDir, `${stem}.docx`);

  try {
    const args = [
      ...prefixArgs,
      absEntry,
      "-f",
      "latex",
      "-t",
      "docx",
      `--resource-path=${options.projectRoot}`,
      "-o",
      outDocx,
    ];
    const absBib = await resolveBibliographyPath(options.projectRoot, entryText);
    if (absBib) {
      args.push("--citeproc", `--bibliography=${absBib}`);
    }

    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: options.projectRoot,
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
    const nodeErr = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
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
    await fs.rm(outDir, { recursive: true, force: true }).catch(() => {});
  }
}
