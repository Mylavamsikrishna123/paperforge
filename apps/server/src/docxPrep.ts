import fs from "node:fs/promises";
import path from "node:path";
import { safeResolveInside } from "./security.ts";

const RASTER_IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".gif", ".webp"];
const COLTYPE_BODY_MAP: Array<[RegExp, string]> = [
  [/\\raggedleft/i, "r"],
  [/\\centering/i, "c"],
];

/**
 * Finds the matching closing brace index for an opening `{` at `openIdx`, respecting escaped braces.
 */
function findMatchingBrace(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Extracts a brace-delimited macro argument starting after whitespace from `startIdx`.
 */
function readBraceArg(text: string, startIdx: number): { value: string; nextIdx: number } | null {
  let i = startIdx;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== "{") return null;
  const closeIdx = findMatchingBrace(text, i);
  if (closeIdx < 0) return null;
  return { value: text.slice(i + 1, closeIdx), nextIdx: closeIdx + 1 };
}

/**
 * Replaces balanced-brace macro invocations such as `\resizebox{w}{h}{body}` or `\IEEEauthorblockN{...}`.
 */
function replaceMacroWithArgs(
  text: string,
  macroName: string,
  argCount: number,
  replacer: (args: string[]) => string
): string {
  const token = `\\${macroName}`;
  let out = "";
  let cursor = 0;

  while (cursor < text.length) {
    const idx = text.indexOf(token, cursor);
    if (idx < 0) {
      out += text.slice(cursor);
      break;
    }
    const afterName = idx + token.length;
    if (afterName < text.length && /[A-Za-z@]/.test(text[afterName])) {
      out += text.slice(cursor, afterName);
      cursor = afterName;
      continue;
    }

    let scan = afterName;
    const args: string[] = [];
    let ok = true;
    for (let a = 0; a < argCount; a++) {
      const parsed = readBraceArg(text, scan);
      if (!parsed) {
        ok = false;
        break;
      }
      args.push(parsed.value);
      scan = parsed.nextIdx;
    }

    if (!ok) {
      out += text.slice(cursor, afterName);
      cursor = afterName;
      continue;
    }
    out += text.slice(cursor, idx) + replacer(args);
    cursor = scan;
  }
  return out;
}

/**
 * Recursively expands `\input{...}` and `\include{...}` within `stageDir` (up to depth 8).
 */
export async function flattenLatexInputs(
  stageDir: string,
  relEntry: string,
  visited = new Set<string>(),
  depth = 0
): Promise<string> {
  if (depth > 8) return "";
  const absEntry = await safeResolveInside(stageDir, relEntry);
  const normKey = relEntry.replace(/\\/g, "/");
  if (visited.has(normKey)) return "";
  visited.add(normKey);

  let raw = await fs.readFile(absEntry, "utf8");
  raw = raw.replace(/\\endinput\b[\s\S]*$/, "");

  const directiveRe = /(^|[^\\])\\(input|include)\s*\{([^}]+)\}/gm;
  let result = "";
  let lastIndex = 0;

  for (const match of raw.matchAll(directiveRe)) {
    const matchStart = match.index ?? 0;
    const prefix = match[1];
    const target = match[3].trim();
    result += raw.slice(lastIndex, matchStart) + prefix;
    lastIndex = matchStart + match[0].length;

    const candidates = target.endsWith(".tex") ? [target] : [target, `${target}.tex`];
    let resolvedContent: string | null = null;
    for (const candidate of candidates) {
      try {
        resolvedContent = await flattenLatexInputs(stageDir, candidate, new Set(visited), depth + 1);
        break;
      } catch {
        // Try next candidate
      }
    }
    result += resolvedContent ?? match[0].slice(prefix.length);
  }
  result += raw.slice(lastIndex);
  return result;
}

function splitTopLevelLatexLines(body: string): string[] {
  const parts: string[] = [];
  let braceDepth = 0;
  let envDepth = 0;
  let start = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (body.startsWith("\\begin{", i)) envDepth++;
    else if (body.startsWith("\\end{", i)) envDepth = Math.max(0, envDepth - 1);
    else if (braceDepth === 0 && envDepth === 0 && body.startsWith("\\\\", i)) {
      let skip = 2;
      if (body[i + skip] === "[") {
        const endOpt = body.indexOf("]", i + skip);
        if (endOpt > 0) skip = endOpt - i + 1;
      }
      parts.push(body.slice(start, i));
      start = i + skip;
      i = start - 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((s) => s.trim()).filter(Boolean);
}

function normalizeTableColumns(spec: string, customColMap: Map<string, string>): string {
  let out = "";
  let i = 0;
  while (i < spec.length) {
    const ch = spec[i];
    if (ch === "@" || ch === "!" || ch === ">" || ch === "<") {
      if (spec[i + 1] === "{") {
        const close = findMatchingBrace(spec, i + 1);
        if (close > 0) {
          i = close + 1;
          continue;
        }
      }
    }
    if (ch === "p" || ch === "m" || ch === "b") {
      if (spec[i + 1] === "{") {
        const close = findMatchingBrace(spec, i + 1);
        if (close > 0) {
          out += "l";
          i = close + 1;
          continue;
        }
      }
    }
    if (ch === "l" || ch === "c" || ch === "r" || ch === "|") {
      out += ch;
    } else if (ch === "X") {
      out += "l";
    } else if (customColMap.has(ch)) {
      out += customColMap.get(ch)!;
    } else if (ch === "S" || ch === "L" || ch === "R" || ch === "C") {
      if (ch === "S" && spec[i + 1] === "[") {
        let depth = 0;
        let j = i + 1;
        while (j < spec.length) {
          if (spec[j] === "[") depth++;
          else if (spec[j] === "]") {
            depth--;
            if (depth === 0) {
              i = j;
              break;
            }
          }
          j++;
        }
      }
      out += ch === "L" ? "l" : ch === "C" ? "c" : "r";
    }
    i++;
  }
  return out || "l";
}

function flattenMultirow(text: string): string {
  // \multirow[vpos]{nrows}[bigstruts]{width}[vmove]{text}
  let out = "";
  let cursor = 0;
  const token = "\\multirow";
  while (cursor < text.length) {
    const idx = text.indexOf(token, cursor);
    if (idx < 0) {
      out += text.slice(cursor);
      break;
    }
    const afterName = idx + token.length;
    if (afterName < text.length && /[A-Za-z@]/.test(text[afterName])) {
      out += text.slice(cursor, afterName);
      cursor = afterName;
      continue;
    }
    let scan = afterName;
    const skipOpt = () => {
      while (scan < text.length && /\s/.test(text[scan])) scan++;
      if (text[scan] === "[") {
        const end = text.indexOf("]", scan + 1);
        if (end > 0) scan = end + 1;
      }
    };
    skipOpt();
    const nrows = readBraceArg(text, scan);
    if (!nrows) {
      out += text.slice(cursor, afterName);
      cursor = afterName;
      continue;
    }
    scan = nrows.nextIdx;
    skipOpt();
    const width = readBraceArg(text, scan);
    if (!width) {
      out += text.slice(cursor, afterName);
      cursor = afterName;
      continue;
    }
    scan = width.nextIdx;
    skipOpt();
    const body = readBraceArg(text, scan);
    if (!body) {
      out += text.slice(cursor, afterName);
      cursor = afterName;
      continue;
    }
    out += text.slice(cursor, idx) + body.value;
    cursor = body.nextIdx;
  }
  return out;
}

function findMatchingAsset(targetRaw: string, workspaceFilesLower: Map<string, string>): string | null {
  const clean = targetRaw.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean) return null;

  const exact = workspaceFilesLower.get(clean.toLowerCase());
  if (exact && RASTER_IMAGE_EXTS.includes(path.extname(exact).toLowerCase())) {
    return exact;
  }
  const stem = clean.replace(/\.[^/.]+$/, "");
  for (const ext of RASTER_IMAGE_EXTS) {
    const candidate = workspaceFilesLower.get(`${stem}${ext}`.toLowerCase());
    if (candidate) return candidate;
  }
  return null;
}

/**
 * Normalizes multi-line math, booktabs/tabularx tables, cross-references, IEEE/Springer author blocks,
 * TikZ placeholders, and figure/table captions so Pandoc emits clean native OOXML structures.
 */
export function normalizeLatexForDocx(rawSource: string, workspaceFiles: string[]): string {
  let tex = rawSource;
  const workspaceFilesLower = new Map<string, string>();
  for (const rel of workspaceFiles) {
    workspaceFilesLower.set(rel.replace(/\\/g, "/").toLowerCase(), rel.replace(/\\/g, "/"));
  }

  // 1. Collect custom column types (\newcolumntype{Y}{...}) and unwrap resized/adjusted tables
  const customColMap = new Map<string, string>();
  tex = tex.replace(/\\newcolumntype\{([^}]+)\}(?:\[\d+\])?\{([^}]*)\}/g, (_m, name: string, def: string) => {
    let mapped = "l";
    for (const [re, align] of COLTYPE_BODY_MAP) {
      if (re.test(def)) mapped = align;
    }
    customColMap.set(name.trim(), mapped);
    return "";
  });
  tex = replaceMacroWithArgs(tex, "resizebox", 3, (args) => args[2]);
  tex = replaceMacroWithArgs(tex, "adjustbox", 2, (args) => args[1]);

  // 2. Author / institution / keyword macros (IEEEtran, LNCS, elektr.cls)
  tex = tex.replace(/\\IEEEauthorrefmark\{[^}]*\}/g, "");
  tex = replaceMacroWithArgs(tex, "IEEEauthorblockN", 1, (args) => `${args[0].trim()} `);
  tex = replaceMacroWithArgs(tex, "IEEEauthorblockA", 1, (args) => `(${args[0].replace(/\\\\/g, ", ").trim()})`);
  tex = replaceMacroWithArgs(tex, "institute", 1, (args) => `\\date{${args[0].replace(/\\email\{([^}]*)\}/g, "$1")}}`);
  tex = tex.replace(/\\begin\{IEEEkeywords\}([\s\S]*?)\\end\{IEEEkeywords\}/g, (_m, kw: string) => {
    return `\\paragraph*{Index Terms:} ${kw.trim()}`;
  });
  tex = tex.replace(/\\(?:yil|vol|fpage|lpage|doi)\{[^}]*\}/g, "");
  tex = tex.replace(
    /\\begin\{abstract\}([\s\S]*?)\\keywords\{([^}]*)\}([\s\S]*?)\\end\{abstract\}/g,
    (_m, pre: string, kw: string, post: string) => {
      const cleanedKw = kw.replace(/\s*\\and\b\s*/g, ", ").trim();
      return `\\begin{abstract}${pre}${post}\\end{abstract}\n\\paragraph*{Keywords:} ${cleanedKw}`;
    }
  );
  tex = tex.replace(/\\keywords\{([^}]*)\}/g, (_m, kw: string) => {
    const cleanedKw = kw.replace(/\s*\\and\b\s*/g, ", ").trim();
    return `\\paragraph*{Keywords:} ${cleanedKw}`;
  });

  // 3. Normalize tabular / tabularx / tabular* + multirow + booktabs optional rule arguments
  tex = tex.replace(
    /\\begin\{(tabularx|tabular\*)\}\{[^}]*\}\{([^}]*)\}/g,
    (_m, _env: string, spec: string) => `\\begin{tabular}{${normalizeTableColumns(spec, customColMap)}}`
  );
  tex = tex.replace(
    /\\begin\{tabular\}\{([^}]*)\}/g,
    (_m, spec: string) => `\\begin{tabular}{${normalizeTableColumns(spec, customColMap)}}`
  );
  tex = flattenMultirow(tex);
  tex = tex.replace(/\\end\{(?:tabularx|tabular\*)\}/g, "\\end{tabular}");
  tex = tex.replace(/\\(toprule|midrule|bottomrule)\[[^\]]*\]/g, "\\$1");
  tex = tex.replace(/\\cmidrule(?:\([^)]*\))?\{[^}]*\}/g, "\\midrule");
  tex = tex.replace(/\\cline\{[^}]*\}/g, "\\midrule");

  // 4. Number equations + split multi-line align/eqnarray/gather cleanly to prevent literal `&amp;` in OMML
  const eqLabels = new Map<string, number>();
  let eqCounter = 0;

  tex = tex.replace(/\\begin\{equation\}([\s\S]*?)\\end\{equation\}/g, (full, body: string) => {
    eqCounter++;
    for (const lm of body.matchAll(/\\label\{([^}]+)\}/g)) {
      eqLabels.set(lm[1].trim(), eqCounter);
    }
    return full;
  });

  tex = tex.replace(
    /\\begin\{(align\*?|eqnarray\*?|gather\*?|multline\*?)\}([\s\S]*?)\\end\{\1\}/g,
    (_full, envName: string, body: string) => {
      const starred = envName.endsWith("*");
      const lines = splitTopLevelLatexLines(body);
      const rendered: string[] = [];

      for (const rawLine of lines) {
        const hasNoNum = /\\(?:nonumber|notag)\b/.test(rawLine);
        const lineLabels = [...rawLine.matchAll(/\\label\{([^}]+)\}/g)].map((m) => m[1].trim());
        const cleaned = rawLine
          .replace(/\\(?:nonumber|notag)\b/g, "")
          .replace(/\\label\{[^}]+\}/g, "")
          .replace(/\s*&\s*(=|\\approx|\\leq|\\geq|\\equiv|\\sim|<|>)/g, " $1")
          .replace(/(^|\s)&(\s|$)/g, " ")
          .trim();

        if (!cleaned) continue;
        if (!starred && !hasNoNum) {
          eqCounter++;
          for (const lbl of lineLabels) eqLabels.set(lbl, eqCounter);
        } else if (lineLabels.length > 0) {
          for (const lbl of lineLabels) eqLabels.set(lbl, Math.max(1, eqCounter));
        }
        rendered.push(`\\[\n${cleaned}\n\\]`);
      }
      return rendered.join("\n");
    }
  );

  // 5. Resolve equation cross-references (\eqref, \autoref, \cref, fallback \ref) & label map
  const labelDisplay = new Map<string, { kind: string; num: string }>();
  let figCounter = 0;
  let tabCounter = 0;
  let chapCounter = 0;
  let secCounter = 0;
  let subCounter = 0;

  // Number figures, tables, chapters, and sections cleanly for captions & autoref/cref resolution
  tex = tex.replace(
    /\\begin\{(figure|table)\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{\1\}/g,
    (_full, kind: "figure" | "table", inner: string) => {
      const num = kind === "figure" ? ++figCounter : ++tabCounter;
      const prefix = kind === "figure" ? "Figure" : "Table";
      for (const lm of inner.matchAll(/\\label\{([^}]+)\}/g)) {
        labelDisplay.set(lm[1].trim(), { kind: prefix, num: String(num) });
      }
      const nextInner = replaceMacroWithArgs(inner, "caption", 1, (args) => {
        const capText = args[0].trim();
        const alreadyPrefixed =
          kind === "figure" ? /^(?:Figure|Fig\.?)\s+\d+/i.test(capText) : /^Table\s+\d+/i.test(capText);
        return alreadyPrefixed ? `\\caption{${capText}}` : `\\caption{\\textbf{${prefix} ${num}:} ${capText}}`;
      });
      return `\\begin{${kind}}\n${nextInner}\n\\end{${kind}}`;
    }
  );

  for (const sm of tex.matchAll(/\\(chapter|section|subsection)\*?\{([^}]*)\}(?:\s*\\label\{([^}]+)\})?/g)) {
    const cmd = sm[1];
    const lbl = sm[3]?.trim();
    if (cmd === "chapter") {
      chapCounter++;
      secCounter = 0;
      subCounter = 0;
      if (lbl) labelDisplay.set(lbl, { kind: "Chapter", num: String(chapCounter) });
    } else if (cmd === "section") {
      secCounter++;
      subCounter = 0;
      const num = chapCounter > 0 ? `${chapCounter}.${secCounter}` : String(secCounter);
      if (lbl) labelDisplay.set(lbl, { kind: "Section", num });
    } else {
      subCounter++;
      const prefix = chapCounter > 0 ? `${chapCounter}.${secCounter}` : String(secCounter);
      const num = `${prefix}.${subCounter}`;
      if (lbl) labelDisplay.set(lbl, { kind: "Section", num });
    }
  }

  for (const [eqLbl, num] of eqLabels.entries()) {
    labelDisplay.set(eqLbl, { kind: "Equation", num: `(${num})` });
  }

  tex = tex.replace(/\\eqref\{([^}]+)\}/g, (_m, key: string) => {
    const k = key.trim();
    const eqNum = eqLabels.get(k);
    if (eqNum !== undefined) return `(${eqNum})`;
    const info = labelDisplay.get(k);
    return info ? `(${info.num.replace(/^\(|\)$/g, "")})` : `(${k})`;
  });

  tex = tex.replace(/\\(?:autoref|cref|Cref)\{([^}]+)\}/g, (_m, rawKeys: string) => {
    const parts = rawKeys.split(",").map((raw) => {
      const k = raw.trim();
      const info = labelDisplay.get(k);
      return info ? `${info.kind} ${info.num}` : k;
    });
    return parts.join(", ");
  });

  tex = tex.replace(/\\ref\{([^}]+)\}/g, (full, key: string) => {
    const eqNum = eqLabels.get(key.trim());
    return eqNum !== undefined ? String(eqNum) : full;
  });

  // 6. Handle TikZ diagrams & vector-only \includegraphics assets cleanly
  tex = tex.replace(
    /\\begin\{tikzpicture\}(?:\[[^\]]*\])?[\s\S]*?\\end\{tikzpicture\}/g,
    "\\emph{[Diagram rendered in PDF — vector TikZ graphic omitted in .docx export]}"
  );
  tex = tex.replace(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g, (_m, target: string) => {
    const matched = findMatchingAsset(target, workspaceFilesLower);
    if (matched) return `\\includegraphics{${matched}}`;
    return `\\emph{[Figure asset '${target.trim()}' omitted in .docx — open PDF preview for vector graphic]}`;
  });

  return tex;
}

/**
 * Resolves split project `\input`/`\include` files and writes a normalized entry file for Pandoc DOCX export.
 */
export async function prepareLatexForDocx(
  stageDir: string,
  entryFile: string,
  workspaceFiles: string[]
): Promise<string> {
  const flattened = await flattenLatexInputs(stageDir, entryFile);
  const normalized = normalizeLatexForDocx(flattened, workspaceFiles);
  const outName = "__paperforge_docx_entry.tex";
  await fs.writeFile(path.join(stageDir, outName), normalized, "utf8");
  return path.join(stageDir, outName);
}
