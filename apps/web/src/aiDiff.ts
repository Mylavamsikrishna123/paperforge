export type AiEditPresetId =
  | "tighten"
  | "grammar"
  | "table"
  | "figure"
  | "explain-error"
  | "check-citations"
  | "journal-style"
  | "custom";

export interface AiEditPreset {
  id: AiEditPresetId;
  label: string;
  instruction: string;
}

export interface TargetJournalStyle {
  id: string;
  label: string;
  guidance: string;
}

export const TARGET_JOURNAL_STYLES: TargetJournalStyle[] = [
  {
    id: "ieee",
    label: "IEEE Transactions / Conference",
    guidance:
      "Concise IEEE technical style: active/direct academic voice, 'Fig.~\\ref{...}' and 'Table~\\ref{...}' conventions, citations placed cleanly before punctuation, no informal filler.",
  },
  {
    id: "springer",
    label: "Springer LNCS",
    guidance:
      "Formal Springer LNCS style: crisp algorithmic/mathematical clarity, 'Sect.~\\ref{...}' and 'Fig.~\\ref{...}' references, compact paragraphs.",
  },
  {
    id: "tjeecs",
    label: "TUBITAK TJEECS (elektr.cls)",
    guidance:
      "TUBITAK Turkish Journal of Electrical Engineering & Computer Sciences style compatible with elektr.cls: objective formal engineering prose without introducing non-standard packages.",
  },
  {
    id: "nature",
    label: "Nature / Science Concise",
    guidance:
      "High-clarity Nature-style prose: short topic sentences emphasizing significance, active verbs, minimal jargon.",
  },
];

export const AI_EDIT_PRESETS: AiEditPreset[] = [
  {
    id: "tighten",
    label: "Tighten this",
    instruction:
      "Tighten this LaTeX text for clarity and conciseness without removing technical substance, equations, labels, or valid citations.",
  },
  {
    id: "grammar",
    label: "Fix grammar",
    instruction:
      "Fix grammar, spelling, punctuation, and academic phrasing while keeping all LaTeX commands, math expressions, labels, and citations intact.",
  },
  {
    id: "table",
    label: "Generate / Convert Table",
    instruction:
      "Create or convert this content into a clean LaTeX table environment with \\caption, \\label{tab:...}, and tabular columns using standard commands (use \\hline unless booktabs is explicitly loaded) so it compiles cleanly.",
  },
  {
    id: "figure",
    label: "Generate Figure",
    instruction:
      "Generate a clean, compilable LaTeX figure environment (\\begin{figure}[t]...\\end{figure}) with \\centering, \\caption, and \\label{fig:...} for this description. Reference ONLY an existing project asset filename if listed; otherwise use a clean \\fbox placeholder box instead of inventing a missing image path.",
  },
  {
    id: "explain-error",
    label: "Explain & Fix Error",
    instruction:
      "Explain the LaTeX compile error concisely and propose a minimal fix to the target lines that restores clean Tectonic compilation.",
  },
  {
    id: "check-citations",
    label: "Fix Citations vs .bib",
    instruction:
      "Review citation keys in the target LaTeX text against the allowed BibTeX keys. Only fix obvious typos to match an existing key in the allowed list, or replace ungrounded keys with % TODO cite comment rather than inventing any key.",
  },
  {
    id: "journal-style",
    label: "Rewrite for Journal Style",
    instruction:
      "Rewrite this text to match the target journal style while keeping all equations, macros, \\label/\\ref targets, and valid citations compilable.",
  },
  {
    id: "custom",
    label: "Custom instruction",
    instruction: "",
  },
];

export type HunkDecision = "pending" | "accepted" | "rejected";

export interface DiffHunk {
  id: string;
  origStartLine: number;
  origLineCount: number;
  origLines: string[];
  newLines: string[];
  contextBefore: string[];
  contextAfter: string[];
  decision: HunkDecision;
}

export interface BuiltAiEditPrompt {
  systemPrompt: string;
  userPrompt: string;
  exactPayloadText: string;
}

export interface DiagnosticPromptContext {
  file: string;
  line: number | null;
  severity: string;
  message: string;
  raw?: string;
  logExcerpt?: string;
}

export interface UnknownCitationOccurrence {
  file: string;
  line: number;
  key: string;
  macro: string;
}

export interface CitationAuditReport {
  knownKeys: string[];
  totalReferences: number;
  unknownCitations: UnknownCitationOccurrence[];
  unusedBibKeys: string[];
}

export interface BibEntrySummary {
  key: string;
  entryType: string;
  title: string;
  author: string;
  year: string;
}

const CITATION_MACRO_RE =
  /\\((?:no|auto|paren|text|foot|full|super)?cite[pt]?\*?)(?:\[[^\]]*\]){0,2}\{([^}]+)\}/gi;
const INCLUDEGRAPHICS_RE = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/gi;
const BIB_ENTRY_RE = /@([a-zA-Z]+)\s*[{(]\s*([^,\s}]+)\s*,/g;

function extractBibField(block: string, fieldName: string): string {
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*(?:\\{([^{}]*(?:\\{[^{}]*\\}[^{}]*)*)\\}|"([^"]*)")`, "i");
  const m = block.match(re);
  const raw = m ? (m[1] ?? m[2] ?? "") : "";
  return raw.replace(/[{}]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * Extracts structured BibTeX metadata (`key`, `entryType`, `title`, `author`, `year`) from `.bib` files.
 */
export function extractBibEntries(bibContents: string[]): BibEntrySummary[] {
  const byKey = new Map<string, BibEntrySummary>();
  for (const content of bibContents) {
    if (!content) continue;
    BIB_ENTRY_RE.lastIndex = 0;
    const matches = Array.from(content.matchAll(BIB_ENTRY_RE));
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const entryType = (m[1] ?? "").toLowerCase();
      const entryKey = m[2]?.trim();
      if (!entryKey || entryType === "string" || entryType === "preamble" || entryType === "comment") {
        continue;
      }
      const start = m.index ?? 0;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? content.length) : content.length;
      const entryBlock = content.slice(start, end);
      if (!byKey.has(entryKey)) {
        byKey.set(entryKey, {
          key: entryKey,
          entryType,
          title: extractBibField(entryBlock, "title"),
          author: extractBibField(entryBlock, "author") || extractBibField(entryBlock, "editor"),
          year: extractBibField(entryBlock, "year"),
        });
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Extracts BibTeX entry keys from one or more `.bib` file contents.
 */
export function extractBibKeys(bibContents: string[]): Set<string> {
  return new Set(extractBibEntries(bibContents).map((e) => e.key));
}

/**
 * Finds citation keys referenced in LaTeX text and flags keys absent from known `.bib` entries.
 */
export function findUnknownCitations(latexText: string, knownBibKeys: Set<string>): string[] {
  const referenced = new Set<string>();
  CITATION_MACRO_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CITATION_MACRO_RE.exec(latexText)) !== null) {
    const rawList = match[2] ?? "";
    for (const part of rawList.split(",")) {
      const key = part.trim();
      if (key) referenced.add(key);
    }
  }
  return Array.from(referenced).filter((k) => !knownBibKeys.has(k));
}

/**
 * Finds `\includegraphics{...}` targets that do not match any real project image asset.
 */
export function findMissingFigureAssets(latexText: string, projectAssets: string[]): string[] {
  const normalizedAssets = new Set<string>();
  for (const asset of projectAssets) {
    const clean = asset.replace(/\\/g, "/").replace(/^\.\//, "");
    normalizedAssets.add(clean);
    normalizedAssets.add(clean.replace(/\.[^/.]+$/, ""));
  }

  const missing = new Set<string>();
  INCLUDEGRAPHICS_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INCLUDEGRAPHICS_RE.exec(latexText)) !== null) {
    const target = (match[1] ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
    if (!target) continue;
    const stem = target.replace(/\.[^/.]+$/, "");
    if (!normalizedAssets.has(target) && !normalizedAssets.has(stem)) {
      missing.add(target);
    }
  }
  return Array.from(missing);
}

/**
 * Audits all `.tex` files in the project against `.bib` entries, reporting undefined keys and uncited entries.
 */
export function auditProjectCitations(
  texDocs: Array<{ file: string; content: string }>,
  bibContents: string[]
): CitationAuditReport {
  const knownSet = extractBibKeys(bibContents);
  const citedSet = new Set<string>();
  const unknownCitations: UnknownCitationOccurrence[] = [];
  let totalReferences = 0;

  for (const doc of texDocs) {
    const lines = doc.content.replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i];
      // Strip TeX comments outside escaped \%
      const uncommented = lineText.replace(/(^|[^\\])%.*/, "$1");
      CITATION_MACRO_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CITATION_MACRO_RE.exec(uncommented)) !== null) {
        const macro = `\\${match[1]}`;
        const keys = (match[2] ?? "").split(",").map((k) => k.trim()).filter(Boolean);
        for (const key of keys) {
          totalReferences++;
          citedSet.add(key);
          if (!knownSet.has(key)) {
            unknownCitations.push({
              file: doc.file,
              line: i + 1,
              key,
              macro,
            });
          }
        }
      }
    }
  }

  const knownKeys = Array.from(knownSet).sort();
  const unusedBibKeys = knownKeys.filter((k) => !citedSet.has(k));
  return { knownKeys, totalReferences, unknownCitations, unusedBibKeys };
}

/**
 * Extracts a bounded line window around a diagnostic line so error fixes stay surgical.
 */
export function extractErrorContextWindow(
  fullDocument: string,
  targetLine: number | null,
  radius = 12
): {
  fromOffset: number;
  toOffset: number;
  startLine: number;
  endLine: number;
  text: string;
} {
  const lines = fullDocument.split(/\r?\n/);
  const totalLines = Math.max(1, lines.length);
  const pivot = targetLine && targetLine >= 1 ? Math.min(targetLine, totalLines) : 1;
  const startLine = Math.max(1, pivot - radius);
  const endLine = Math.min(totalLines, pivot + radius);

  // Compute exact byte/char offsets preserving existing line endings
  const lineMatches = Array.from(fullDocument.matchAll(/[^\n]*(?:\n|$)/g));
  let fromOffset = 0;
  let toOffset = fullDocument.length;
  let lineNum = 1;
  for (const m of lineMatches) {
    if (m[0] === "" && m.index === fullDocument.length) break;
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (lineNum === startLine) {
      fromOffset = start;
    }
    if (lineNum === endLine) {
      toOffset = fullDocument[end - 1] === "\n" ? end - (fullDocument[end - 2] === "\r" ? 2 : 1) : end;
      break;
    }
    lineNum++;
  }

  return {
    fromOffset,
    toOffset,
    startLine,
    endLine,
    text: fullDocument.slice(fromOffset, toOffset),
  };
}

/**
 * Builds the exact system + user prompt sent to an AI provider, including BibTeX, asset, error, and journal constraints.
 */
export function buildAiEditPrompt(args: {
  presetId?: AiEditPresetId;
  instruction: string;
  targetText: string;
  filePath: string;
  bibKeys: string[];
  projectAssets?: string[];
  diagnostic?: DiagnosticPromptContext | null;
  journalGuidance?: string;
}): BuiltAiEditPrompt {
  const cleanInstruction = args.instruction.trim();
  const isExplain = args.presetId === "explain-error";
  const bibClause =
    args.bibKeys.length > 0
      ? `Allowed BibTeX keys from project .bib files (NEVER invent new citation keys outside this list): ${args.bibKeys.slice(0, 120).join(", ")}.`
      : "No .bib entries were found in the project. NEVER invent or fabricate \\cite{...} keys.";

  const assetsClause =
    args.projectAssets && args.projectAssets.length > 0
      ? `Available project figure assets (reference ONLY from this list if using \\includegraphics): ${args.projectAssets.slice(0, 50).join(", ")}.`
      : "No image asset files exist in this project. If generating a figure, use a compilable \\fbox placeholder instead of a missing \\includegraphics path.";

  const formatRule = isExplain
    ? [
        "Respond strictly using these two XML tags:",
        "<explanation>1-3 sentences explaining the root cause and fix.</explanation>",
        "<replacement>Exact revised LaTeX lines for the target snippet (valid LaTeX only, no prose).</replacement>",
      ].join("\n")
    : "Return ONLY the revised LaTeX text for the provided target snippet — no commentary, explanations, or markdown prose before or after.";

  const systemPrompt = [
    "You are a surgical LaTeX academic writing assistant inside PaperForge.",
    formatRule,
    "Preserve mathematical notation, \\label{...}, \\ref{...}, and existing packages so Tectonic compilation continues to succeed.",
    bibClause,
    assetsClause,
    args.journalGuidance ? `Target journal guidance: ${args.journalGuidance}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const diagLines = args.diagnostic
    ? [
        "",
        `Compile diagnostic (${args.diagnostic.severity} at ${args.diagnostic.file}:${args.diagnostic.line ?? "?"}): ${args.diagnostic.message}`,
        args.diagnostic.raw ? `Raw compiler line: ${args.diagnostic.raw}` : "",
        args.diagnostic.logExcerpt ? `Compiler log excerpt:\n${args.diagnostic.logExcerpt.slice(-1200)}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const userPrompt = [
    `File: ${args.filePath}`,
    `Instruction: ${cleanInstruction}`,
    diagLines,
    "",
    "Target LaTeX text:",
    "<<<PAPERFORGE_TARGET",
    args.targetText,
    "PAPERFORGE_TARGET>>>",
  ]
    .filter((l) => l !== undefined)
    .join("\n");

  const exactPayloadText = `[SYSTEM]\n${systemPrompt}\n\n[USER]\n${userPrompt}`;
  return { systemPrompt, userPrompt, exactPayloadText };
}

/**
 * Extracts `<explanation>` and `<replacement>` blocks for compile-error fixes.
 */
export function parseExplainAndFixReply(rawReply: string): {
  explanation: string;
  replacement: string;
} {
  const normalized = rawReply.replace(/\r\n/g, "\n").trim();
  const expMatch = normalized.match(/<explanation>\s*([\s\S]*?)\s*<\/explanation>/i);
  const repMatch = normalized.match(/<replacement>\s*([\s\S]*?)\s*<\/replacement>/i);

  if (expMatch || repMatch) {
    return {
      explanation: expMatch ? expMatch[1].trim() : "",
      replacement: repMatch ? extractAiReplacementText(repMatch[1]) : "",
    };
  }

  return {
    explanation: "",
    replacement: extractAiReplacementText(normalized),
  };
}

/**
 * Strips accidental outer markdown fences (```latex ... ```) returned by LLMs.
 */
export function extractAiReplacementText(rawReply: string): string {
  const normalized = rawReply.replace(/\r\n/g, "\n").trim();
  const singleFence = normalized.match(/^```(?:latex|tex)?\s*\n([\s\S]*?)\n```$/i);
  if (singleFence) {
    return singleFence[1];
  }
  return normalized;
}

type DiffOp =
  | { type: "equal"; line: string }
  | { type: "delete"; line: string }
  | { type: "insert"; line: string };

function computeLineOps(origLines: string[], newLines: string[]): DiffOp[] {
  // Trim shared prefix/suffix to keep DP compact on large files
  let prefix = 0;
  while (prefix < origLines.length && prefix < newLines.length && origLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let origEnd = origLines.length;
  let newEnd = newLines.length;
  while (origEnd > prefix && newEnd > prefix && origLines[origEnd - 1] === newLines[newEnd - 1]) {
    origEnd--;
    newEnd--;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: "equal", line: origLines[i] });
  }

  const a = origLines.slice(prefix, origEnd);
  const b = newLines.slice(prefix, newEnd);

  // Fallback safeguard for pathological huge diffs (>1200 changed lines)
  if (a.length * b.length > 400_000) {
    for (const line of a) ops.push({ type: "delete", line });
    for (const line of b) ops.push({ type: "insert", line });
  } else {
    const m = a.length;
    const n = b.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        ops.push({ type: "equal", line: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ type: "delete", line: a[i] });
        i++;
      } else {
        ops.push({ type: "insert", line: b[j] });
        j++;
      }
    }
    while (i < m) {
      ops.push({ type: "delete", line: a[i++] });
    }
    while (j < n) {
      ops.push({ type: "insert", line: b[j++] });
    }
  }

  for (let i = origEnd; i < origLines.length; i++) {
    ops.push({ type: "equal", line: origLines[i] });
  }
  return ops;
}

/**
 * Computes grouped per-change diff hunks; every hunk starts as `"pending"` so zero AI edits apply automatically.
 */
export function computeLineDiffHunks(
  originalText: string,
  proposedText: string,
  baseLineNumber = 1,
  contextLines = 2
): DiffHunk[] {
  const normOrig = originalText.replace(/\r\n/g, "\n");
  const normNew = proposedText.replace(/\r\n/g, "\n");
  if (normOrig === normNew) return [];

  const origLines = normOrig.split("\n");
  const newLines = normNew.split("\n");
  const ops = computeLineOps(origLines, newLines);

  const hunks: DiffHunk[] = [];
  let origCursor = 0; // 0-based index in origLines
  let idx = 0;

  while (idx < ops.length) {
    if (ops[idx].type === "equal") {
      origCursor++;
      idx++;
      continue;
    }

    const startCursor = origCursor;
    const contextBeforeStart = Math.max(0, startCursor - contextLines);
    const contextBefore = origLines.slice(contextBeforeStart, startCursor);
    const hunkOrig: string[] = [];
    const hunkNew: string[] = [];

    while (idx < ops.length && ops[idx].type !== "equal") {
      if (ops[idx].type === "delete") {
        hunkOrig.push(ops[idx].line);
        origCursor++;
      } else {
        hunkNew.push(ops[idx].line);
      }
      idx++;
    }

    const contextAfter = origLines.slice(origCursor, origCursor + contextLines);
    hunks.push({
      id: `hunk-${hunks.length + 1}`,
      origStartLine: baseLineNumber + startCursor,
      origLineCount: hunkOrig.length,
      origLines: hunkOrig,
      newLines: hunkNew,
      contextBefore,
      contextAfter,
      decision: "pending",
    });
  }

  return hunks;
}

/**
 * Applies ONLY explicitly `"accepted"` hunks to `originalText`. `"pending"` and `"rejected"` hunks preserve original lines.
 */
export function applyDiffDecisions(originalText: string, hunks: DiffHunk[], baseLineNumber = 1): string {
  const hasCrlf = /\r\n/.test(originalText);
  const normOrig = originalText.replace(/\r\n/g, "\n");
  const origLines = normOrig.split("\n");
  const outLines: string[] = [];

  let cursor = 0;
  for (const hunk of hunks) {
    const hunkStartIdx = Math.max(0, hunk.origStartLine - baseLineNumber);
    while (cursor < hunkStartIdx && cursor < origLines.length) {
      outLines.push(origLines[cursor++]);
    }
    if (hunk.decision === "accepted") {
      outLines.push(...hunk.newLines);
    } else {
      outLines.push(...hunk.origLines);
    }
    cursor += hunk.origLineCount;
  }

  while (cursor < origLines.length) {
    outLines.push(origLines[cursor++]);
  }

  const joined = outLines.join("\n");
  return hasCrlf ? joined.replace(/\n/g, "\r\n") : joined;
}

/**
 * Splices an accepted edit replacement back into the full source document, preserving CRLF if present.
 */
export function spliceSelectionReplacement(
  fullDocument: string,
  fromOffset: number,
  toOffset: number,
  replacement: string
): string {
  const safeFrom = Math.max(0, Math.min(fromOffset, fullDocument.length));
  const safeTo = Math.max(safeFrom, Math.min(toOffset, fullDocument.length));
  const usesCrlf = /\r\n/.test(fullDocument);
  const normalizedReplacement = usesCrlf
    ? replacement.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n")
    : replacement.replace(/\r\n/g, "\n");
  return `${fullDocument.slice(0, safeFrom)}${normalizedReplacement}${fullDocument.slice(safeTo)}`;
}
