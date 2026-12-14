export type DiagnosticSeverity = "error" | "warning" | "info";

export interface CompileDiagnostic {
  file: string;
  line: number | null;
  column: number;
  severity: DiagnosticSeverity;
  message: string;
  raw: string;
}

const SEVERITY_RANK: Record<DiagnosticSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

export function normalizeDiagnosticFile(rawFile: string, stageDir?: string): string {
  const cleaned = rawFile.trim().replace(/\\/g, "/");
  if (stageDir) {
    const normStage = stageDir.replace(/\\/g, "/").replace(/\/+$/, "");
    if (cleaned.toLowerCase().startsWith(normStage.toLowerCase() + "/")) {
      return cleaned.slice(normStage.length + 1);
    }
  }
  return cleaned.replace(/^\.\//, "");
}

function fileBaseKey(file: string): string {
  return file.replace(/\\/g, "/").replace(/\.tex$/i, "").toLowerCase();
}

function pushUniqueDiagnostic(list: CompileDiagnostic[], diag: CompileDiagnostic): void {
  const diagKey = fileBaseKey(diag.file);
  const exists = list.some((d) => {
    if (d.severity !== diag.severity) return false;
    const sameFile = fileBaseKey(d.file) === diagKey || fileBaseKey(d.file).endsWith(`/${diagKey}`) || diagKey.endsWith(`/${fileBaseKey(d.file)}`);
    if (!sameFile) return false;
    if (d.line === diag.line && d.message === diag.message) return true;
    // Collapse matching line+file error/warning when .log repeats Tectonic's stderr line
    if (diag.line !== null && d.line === diag.line && (d.message.includes(diag.message) || diag.message.includes(d.message))) {
      return true;
    }
    return false;
  });
  if (!exists) list.push(diag);
}

function updateFileFrames(
  line: string,
  state: { depth: number; frames: Array<{ depth: number; file: string }> },
  stageDir?: string
): void {
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "(") {
      state.depth++;
      const fm = /^((?:[A-Za-z]:)?[^\s()<>]+\.(?:tex|cls|sty|bib))/i.exec(line.slice(i + 1));
      if (fm) {
        state.frames.push({ depth: state.depth, file: normalizeDiagnosticFile(fm[1], stageDir) });
        i += fm[1].length;
      }
    } else if (ch === ")" && state.depth > 0) {
      while (state.frames.length > 1 && state.frames[state.frames.length - 1].depth >= state.depth) {
        state.frames.pop();
      }
      state.depth--;
    }
  }
}

/**
 * Pure parser for Tectonic stderr/stdout and TeX `.log` output.
 * Extracts deduplicated `{ file, line, severity, message, raw }` diagnostics without performing I/O.
 */
export function parseTexDiagnostics(logText: string, defaultFile: string, stageDir?: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = logText.split(/\r?\n/);
  const fileState = { depth: 0, frames: [{ depth: 0, file: normalizeDiagnosticFile(defaultFile, stageDir) }] };

  const tectonicLineRe = /^(error|warning|info):\s+((?:[A-Za-z]:)?[^:\n]+):(\d+):(?:\d+:)?\s*(.+)$/i;
  const tectonicNoLineRe = /^(error|warning|info):\s+((?:[A-Za-z]:)?[^:\n]+\.(?:tex|bib|cls|sty)):\s*(.+)$/i;
  const bangErrorRe = /^!\s+(.+)$/;
  const teXLineNumRe = /^l\.(\d+)\b(.*)$/;
  const boxWarnRe = /^((?:Overfull|Underfull)\s+\\(?:hbox|vbox)\b.*?)(?:\s+(?:at lines?|in paragraph at lines)\s+(\d+)(?:--\d+)?)?$/i;
  const latexWarnRe = /^(?:LaTeX|Package\s+\S+)\s+Warning:\s*(.+)$/i;

  let pendingBang: { message: string; file: string; raw: string } | null = null;
  let pendingWarn: { text: string; file: string; rawLines: string[] } | null = null;

  const currentFile = () => fileState.frames[fileState.frames.length - 1]?.file || defaultFile;

  const flushBang = () => {
    if (!pendingBang) return;
    const dup = diagnostics.some((d) => d.severity === "error" && d.message === pendingBang!.message);
    if (!dup) {
      pushUniqueDiagnostic(diagnostics, {
        file: pendingBang.file,
        line: null,
        column: 1,
        severity: "error",
        message: pendingBang.message,
        raw: pendingBang.raw,
      });
    }
    pendingBang = null;
  };

  const flushWarn = () => {
    if (!pendingWarn) return;
    const lineMatch = /on input line (\d+)/i.exec(pendingWarn.text);
    const cleanedMsg = pendingWarn.text.replace(/\s+on input line \d+\.?$/i, "").trim();
    pushUniqueDiagnostic(diagnostics, {
      file: pendingWarn.file,
      line: lineMatch ? Math.max(1, Number(lineMatch[1])) : null,
      column: 1,
      severity: "warning",
      message: cleanedMsg,
      raw: pendingWarn.rawLines.join("\n"),
    });
    pendingWarn = null;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (pendingWarn) {
      if (trimmed && !trimmed.startsWith("!") && !/^(?:error|warning|info|Overfull|Underfull|LaTeX|Package)\b/i.test(trimmed)) {
        pendingWarn.text += ` ${trimmed}`;
        pendingWarn.rawLines.push(rawLine);
        if (/\.\s*$/.test(trimmed) || /on input line \d+/i.test(trimmed)) {
          flushWarn();
        }
        continue;
      }
      flushWarn();
    }

    const tm = tectonicLineRe.exec(trimmed);
    if (tm) {
      flushBang();
      const sev = tm[1].toLowerCase() as DiagnosticSeverity;
      pushUniqueDiagnostic(diagnostics, {
        file: normalizeDiagnosticFile(tm[2], stageDir),
        line: Math.max(1, Number(tm[3]) || 1),
        column: 1,
        severity: sev,
        message: tm[4].trim(),
        raw: rawLine,
      });
      continue;
    }

    const nlm = tectonicNoLineRe.exec(trimmed);
    if (nlm) {
      flushBang();
      const sev = nlm[1].toLowerCase() as DiagnosticSeverity;
      pushUniqueDiagnostic(diagnostics, {
        file: normalizeDiagnosticFile(nlm[2], stageDir),
        line: null,
        column: 1,
        severity: sev,
        message: nlm[3].trim(),
        raw: rawLine,
      });
      continue;
    }

    updateFileFrames(rawLine, fileState, stageDir);

    const bm = bangErrorRe.exec(trimmed);
    if (bm) {
      flushBang();
      pendingBang = {
        message: bm[1].trim(),
        file: currentFile(),
        raw: rawLine,
      };
      continue;
    }

    const lm = teXLineNumRe.exec(trimmed);
    if (lm && pendingBang) {
      const parsedLine = Math.max(1, Number(lm[1]) || 1);
      const ctx = lm[2].trim();
      pushUniqueDiagnostic(diagnostics, {
        file: pendingBang.file,
        line: parsedLine,
        column: 1,
        severity: "error",
        message: ctx ? `${pendingBang.message} (${ctx})` : pendingBang.message,
        raw: `${pendingBang.raw}\n${rawLine}`,
      });
      pendingBang = null;
      continue;
    }

    const lw = latexWarnRe.exec(trimmed);
    if (lw) {
      pendingWarn = { text: lw[1].trim(), file: currentFile(), rawLines: [rawLine] };
      if (/on input line \d+/i.test(trimmed) || /\.\s*$/.test(trimmed)) {
        flushWarn();
      }
      continue;
    }

    const box = boxWarnRe.exec(trimmed);
    if (box) {
      const lineNum = box[2] ? Math.max(1, Number(box[2])) : null;
      pushUniqueDiagnostic(diagnostics, {
        file: currentFile(),
        line: lineNum,
        column: 1,
        severity: "warning",
        message: box[1].trim(),
        raw: rawLine,
      });
    }
  }

  flushWarn();
  flushBang();

  return diagnostics.sort((a, b) => {
    if (a.severity !== b.severity) return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    const la = a.line ?? Number.MAX_SAFE_INTEGER;
    const lb = b.line ?? Number.MAX_SAFE_INTEGER;
    return la - lb;
  });
}

/**
 * Locates the earliest unclosed `{` line in a TeX source file when TeX aborts at EOF (`! File ended while scanning`).
 */
export function findUnclosedBraceLine(source: string): number | null {
  const stack: number[] = [];
  const lines = source.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === "\\" && i + 1 < line.length) {
        i++;
        continue;
      }
      if (ch === "%") break;
      if (ch === "{") stack.push(idx + 1);
      else if (ch === "}" && stack.length > 0) stack.pop();
    }
  }
  return stack.length > 0 ? stack[stack.length - 1] : null;
}
