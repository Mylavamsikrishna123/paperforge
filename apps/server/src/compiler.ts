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
}

export interface CompileDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  message: string;
}

export interface CompileResult {
  ok: boolean;
  missingBinary?: string;
  durationMs: number;
  pdf?: Buffer;
  log: string;
  diagnostics: CompileDiagnostic[];
}

export async function probeBinary(command: string): Promise<BinaryStatus> {
  try {
    const { stdout, stderr } = await execFileAsync(command, ["--version"], {
      timeout: 5000,
      windowsHide: true,
    });
    const firstLine = (stdout || stderr).split(/\r?\n/)[0]?.trim() || "installed";
    return { available: true, version: firstLine };
  } catch {
    return { available: false, version: null };
  }
}

/**
 * Parse Tectonic / TeX CLI output into structured editor diagnostics.
 */
export function parseTexDiagnostics(logText: string, defaultFile: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = logText.split(/\r?\n/);

  const tectonicErrRe = /^(error|warning):\s+([^:\n]+):(\d+):(?:\d+:)?\s*(.+)$/i;
  let pendingBangError: string | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const tm = tectonicErrRe.exec(line);
    if (tm) {
      diagnostics.push({
        file: tm[2].trim(),
        line: Math.max(1, Number(tm[3]) || 1),
        column: 1,
        severity: tm[1].toLowerCase() === "warning" ? "warning" : "error",
        message: tm[4].trim(),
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
      const ctx = lineNumMatch[2].trim();
      diagnostics.push({
        file: defaultFile,
        line: Math.max(1, Number(lineNumMatch[1]) || 1),
        column: 1,
        severity: "error",
        message: ctx ? `${pendingBangError} (${ctx})` : pendingBangError,
      });
      pendingBangError = null;
    }
  }

  if (pendingBangError) {
    diagnostics.push({
      file: defaultFile,
      line: 1,
      column: 1,
      severity: "error",
      message: pendingBangError,
    });
  }

  return diagnostics;
}

export async function compileLatexProject(options: {
  projectRoot: string;
  entryFile: string;
  tectonicBin?: string;
  tectonicPrefixArgs?: string[];
  timeoutMs?: number;
}): Promise<CompileResult> {
  const started = Date.now();
  const bin = options.tectonicBin || "tectonic";
  const prefixArgs = options.tectonicPrefixArgs || [];
  const absEntry = await safeResolveInside(options.projectRoot, options.entryFile);
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "paperforge-tex-"));

  try {
    const { stdout, stderr } = await execFileAsync(
      bin,
      [...prefixArgs, "--keep-logs", "--outdir", outDir, absEntry],
      {
        cwd: options.projectRoot,
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: 4 * 1024 * 1024,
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

    const log = [nodeErr.stdout, nodeErr.stderr, nodeErr.message].filter(Boolean).join("\n");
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
