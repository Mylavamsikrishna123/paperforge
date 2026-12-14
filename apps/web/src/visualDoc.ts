export type VisualInlineNode =
  | { type: "text"; text: string }
  | { type: "bold"; children: VisualInlineNode[] }
  | { type: "italic"; macro: "textit" | "emph"; children: VisualInlineNode[] }
  | { type: "code"; text: string }
  | { type: "inlineMath"; delimiter: "$" | "\\("; latex: string }
  | { type: "cite"; macro: string; optArgs: string[]; keys: string[] }
  | { type: "ref"; macro: string; key: string }
  | { type: "rawInline"; raw: string };

interface BlockBase {
  id: string;
  leadingTrivia: string;
  rawSource: string;
  dirty: boolean;
}

export interface SectionBlockNode extends BlockBase {
  type: "section";
  level: 1 | 2 | 3;
  starred: boolean;
  inlines: VisualInlineNode[];
  label: string | null;
}

export interface ParagraphBlockNode extends BlockBase {
  type: "paragraph";
  inlines: VisualInlineNode[];
}

export interface ListBlockNode extends BlockBase {
  type: "list";
  ordered: boolean;
  items: VisualInlineNode[][];
}

export type EquationEnv = "equation" | "equation*" | "align" | "align*" | "gather" | "gather*" | "\\[" | "$$";

export interface EquationBlockNode extends BlockBase {
  type: "equation";
  env: EquationEnv;
  latex: string;
  label: string | null;
}

export interface FigureBlockNode extends BlockBase {
  type: "figure";
  placement: string;
  centered: boolean;
  imagePath: string | null;
  widthSpec: string | null;
  caption: string | null;
  label: string | null;
  rawBody: string | null;
}

export interface TableBlockNode extends BlockBase {
  type: "table";
  placement: string;
  caption: string | null;
  label: string | null;
  colSpec: string;
  booktabs: boolean;
  headers: string[];
  rows: string[][];
  rawBody: string | null;
}

export interface RawBlockNode extends BlockBase {
  type: "rawBlock";
  raw: string;
}

export type VisualBlockNode =
  | SectionBlockNode
  | ParagraphBlockNode
  | ListBlockNode
  | EquationBlockNode
  | FigureBlockNode
  | TableBlockNode
  | RawBlockNode;

export interface VisualDocument {
  hasDocumentEnv: boolean;
  preamble: string;
  blocks: VisualBlockNode[];
  trailingTrivia: string;
  postamble: string;
}

function isEscaped(src: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && src[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function readBalancedGroup(src: string, openIdx: number, openChar = "{", closeChar = "}"): {
  content: string;
  end: number;
} | null {
  if (src[openIdx] !== openChar) return null;
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      i++; // skip escaped char
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return { content: src.slice(openIdx + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

function findUncommentedToken(src: string, token: string, fromIndex = 0): number {
  let idx = fromIndex;
  while (idx < src.length) {
    const lineEnd = src.indexOf("\n", idx);
    const sliceEnd = lineEnd === -1 ? src.length : lineEnd;
    // Scan line up to unescaped % comment
    let commentAt = sliceEnd;
    for (let i = idx; i < sliceEnd; i++) {
      if (src[i] === "%" && !isEscaped(src, i)) {
        commentAt = i;
        break;
      }
    }
    const found = src.slice(idx, commentAt).indexOf(token);
    if (found !== -1) {
      return idx + found;
    }
    if (lineEnd === -1) break;
    idx = lineEnd + 1;
  }
  return -1;
}

const CITE_INLINE_MACROS = new Set([
  "cite",
  "citep",
  "citet",
  "parencite",
  "textcite",
  "autocite",
  "footcite",
  "fullcite",
  "supercite",
  "nocite",
  "citeauthor",
  "citeyear",
]);

const REF_INLINE_MACROS = new Set(["ref", "eqref", "autoref", "cref", "Cref", "pageref"]);

/**
 * Parses LaTeX inline text into bold, italic, code, math, citations, cross-refs, plain text, and raw inline fallback.
 */
export function parseInlineLatex(input: string): VisualInlineNode[] {
  const nodes: VisualInlineNode[] = [];
  let textBuf = "";
  let i = 0;

  const flushText = () => {
    if (textBuf) {
      nodes.push({ type: "text", text: textBuf });
      textBuf = "";
    }
  };

  while (i < input.length) {
    const ch = input[i];

    // Escaped special chars belong to literal text (except \( inline math)
    if (ch === "\\" && i + 1 < input.length) {
      const next = input[i + 1];
      if (next === "(") {
        const closeIdx = input.indexOf("\\)", i + 2);
        if (closeIdx !== -1) {
          flushText();
          nodes.push({ type: "inlineMath", delimiter: "\\(", latex: input.slice(i + 2, closeIdx) });
          i = closeIdx + 2;
          continue;
        }
      }

      if (!/[a-zA-Z]/.test(next)) {
        textBuf += input.slice(i, i + 2);
        i += 2;
        continue;
      }

      const cmdMatch = input.slice(i + 1).match(/^([a-zA-Z]+\*?)/);
      if (cmdMatch) {
        const macroRaw = cmdMatch[1];
        const macroBase = macroRaw.replace(/\*$/, "");
        let cursor = i + 1 + macroRaw.length;

        if (macroRaw === "textbf" || macroRaw === "textit" || macroRaw === "emph" || macroRaw === "texttt") {
          const grp = readBalancedGroup(input, cursor);
          if (grp) {
            flushText();
            if (macroRaw === "textbf") {
              nodes.push({ type: "bold", children: parseInlineLatex(grp.content) });
            } else if (macroRaw === "texttt") {
              nodes.push({ type: "code", text: grp.content });
            } else {
              nodes.push({
                type: "italic",
                macro: macroRaw,
                children: parseInlineLatex(grp.content),
              });
            }
            i = grp.end;
            continue;
          }
        }

        if (CITE_INLINE_MACROS.has(macroBase)) {
          const optArgs: string[] = [];
          while (input[cursor] === "[") {
            const opt = readBalancedGroup(input, cursor, "[", "]");
            if (!opt) break;
            optArgs.push(opt.content);
            cursor = opt.end;
          }
          const grp = readBalancedGroup(input, cursor);
          if (grp) {
            flushText();
            nodes.push({
              type: "cite",
              macro: macroRaw,
              optArgs,
              keys: grp.content
                .split(",")
                .map((k) => k.trim())
                .filter(Boolean),
            });
            i = grp.end;
            continue;
          }
        }

        if (REF_INLINE_MACROS.has(macroRaw)) {
          const grp = readBalancedGroup(input, cursor);
          if (grp) {
            flushText();
            nodes.push({ type: "ref", macro: macroRaw, key: grp.content.trim() });
            i = grp.end;
            continue;
          }
        }

        // Preserve any other inline macro with zero/more arguments as rawInline when it has braces
        if (input[cursor] === "[" || input[cursor] === "{") {
          let end = cursor;
          while (input[end] === "[") {
            const opt = readBalancedGroup(input, end, "[", "]");
            if (!opt) break;
            end = opt.end;
          }
          while (input[end] === "{") {
            const grp = readBalancedGroup(input, end);
            if (!grp) break;
            end = grp.end;
          }
          flushText();
          nodes.push({ type: "rawInline", raw: input.slice(i, end) });
          i = end;
          continue;
        }
      }
    }

    // Inline math $...$ (skip $$ display math)
    if (ch === "$" && !isEscaped(input, i) && input[i + 1] !== "$") {
      let j = i + 1;
      let closed = -1;
      while (j < input.length) {
        if (input[j] === "$" && !isEscaped(input, j)) {
          closed = j;
          break;
        }
        j++;
      }
      if (closed !== -1) {
        flushText();
        nodes.push({ type: "inlineMath", delimiter: "$", latex: input.slice(i + 1, closed) });
        i = closed + 1;
        continue;
      }
    }

    textBuf += ch;
    i++;
  }

  flushText();
  return nodes;
}

export function serializeInlineLatex(nodes: VisualInlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case "text":
          return node.text;
        case "bold":
          return `\\textbf{${serializeInlineLatex(node.children)}}`;
        case "italic":
          return `\\${node.macro}{${serializeInlineLatex(node.children)}}`;
        case "code":
          return `\\texttt{${node.text}}`;
        case "inlineMath":
          return node.delimiter === "\\(" ? `\\(${node.latex}\\)` : `$${node.latex}$`;
        case "cite": {
          const opts = node.optArgs.map((o) => `[${o}]`).join("");
          return `\\${node.macro}${opts}{${node.keys.join(", ")}}`;
        }
        case "ref":
          return `\\${node.macro}{${node.key}}`;
        case "rawInline":
          return node.raw;
      }
    })
    .join("");
}

function findMatchingEnvEnd(src: string, envName: string, bodyStart: number): { bodyEnd: number; fullEnd: number } | null {
  const beginTag = `\\begin{${envName}}`;
  const endTag = `\\end{${envName}}`;
  let depth = 1;
  let pos = bodyStart;

  while (pos < src.length) {
    const nextBegin = findUncommentedToken(src, beginTag, pos);
    const nextEnd = findUncommentedToken(src, endTag, pos);
    if (nextEnd === -1) return null;

    if (nextBegin !== -1 && nextBegin < nextEnd) {
      depth++;
      pos = nextBegin + beginTag.length;
    } else {
      depth--;
      if (depth === 0) {
        return { bodyEnd: nextEnd, fullEnd: nextEnd + endTag.length };
      }
      pos = nextEnd + endTag.length;
    }
  }
  return null;
}

function parseListBlock(
  id: string,
  leadingTrivia: string,
  rawSource: string,
  ordered: boolean,
  innerBody: string
): VisualBlockNode {
  // Complex nested environments inside a list fall back cleanly to rawBlock
  if (/\\begin\{(itemize|enumerate)\}/.test(innerBody)) {
    return { id, type: "rawBlock", leadingTrivia, rawSource, dirty: false, raw: rawSource };
  }

  const items: VisualInlineNode[][] = [];
  const itemMatches = Array.from(innerBody.matchAll(/(^|\n|\s)\\item(?:\[[^\]]*\])?\s*/g));
  if (itemMatches.length === 0) {
    return { id, type: "rawBlock", leadingTrivia, rawSource, dirty: false, raw: rawSource };
  }

  for (let i = 0; i < itemMatches.length; i++) {
    const start = (itemMatches[i].index ?? 0) + itemMatches[i][0].length;
    const end = i + 1 < itemMatches.length ? (itemMatches[i + 1].index ?? innerBody.length) : innerBody.length;
    items.push(parseInlineLatex(innerBody.slice(start, end).trim()));
  }

  return {
    id,
    type: "list",
    leadingTrivia,
    rawSource,
    dirty: false,
    ordered,
    items,
  };
}

function extractCommandArg(src: string, macroName: string): { value: string; optArg: string | null } | null {
  const idx = findUncommentedToken(src, `\\${macroName}`);
  if (idx === -1) return null;
  let cursor = idx + 1 + macroName.length;
  // Ensure macro name boundary
  if (cursor < src.length && /[a-zA-Z]/.test(src[cursor])) return null;
  while (cursor < src.length && /\s/.test(src[cursor])) cursor++;

  let optArg: string | null = null;
  if (src[cursor] === "[") {
    const opt = readBalancedGroup(src, cursor, "[", "]");
    if (opt) {
      optArg = opt.content;
      cursor = opt.end;
    }
  }
  while (cursor < src.length && /\s/.test(src[cursor])) cursor++;
  const grp = readBalancedGroup(src, cursor);
  if (!grp) return null;
  return { value: grp.content, optArg };
}

function parseFigureBlock(
  id: string,
  leadingTrivia: string,
  rawSource: string,
  placement: string,
  body: string
): FigureBlockNode {
  const img = extractCommandArg(body, "includegraphics");
  const cap = extractCommandArg(body, "caption");
  const lbl = extractCommandArg(body, "label");
  const hasComplexSub = /\\begin\{(tikzpicture|subfigure|minipage)\}/.test(body);

  return {
    id,
    type: "figure",
    leadingTrivia,
    rawSource,
    dirty: false,
    placement,
    centered: /\\centering\b/.test(body),
    imagePath: img ? img.value.trim() : null,
    widthSpec: img?.optArg ?? null,
    caption: cap ? cap.value : null,
    label: lbl ? lbl.value.trim() : null,
    rawBody: hasComplexSub || !img ? body : null,
  };
}

function parseTableBlock(
  id: string,
  leadingTrivia: string,
  rawSource: string,
  placement: string,
  body: string
): TableBlockNode {
  const cap = extractCommandArg(body, "caption");
  const lbl = extractCommandArg(body, "label");
  const tabMatch = body.match(/\\begin\{tabular\}\s*\{([^}]*)\}([\s\S]*?)\\end\{tabular\}/);

  if (!tabMatch || /\\multicolumn|\\multirow|\\resizebox/.test(body)) {
    return {
      id,
      type: "table",
      leadingTrivia,
      rawSource,
      dirty: false,
      placement,
      caption: cap ? cap.value : null,
      label: lbl ? lbl.value.trim() : null,
      colSpec: tabMatch?.[1] ?? "",
      booktabs: /\\toprule/.test(body),
      headers: [],
      rows: [],
      rawBody: body,
    };
  }

  const colSpec = tabMatch[1];
  const tabInner = tabMatch[2];
  const booktabs = /\\toprule/.test(tabInner);
  const cleanedLines = tabInner
    .split(/\\\\/)
    .map((chunk) =>
      chunk
        .replace(/\\(toprule|midrule|bottomrule|hline)\b/g, "")
        .trim()
    )
    .filter(Boolean);

  const parsedGrid = cleanedLines.map((row) =>
    row.split("&").map((cell) => cell.trim())
  );

  return {
    id,
    type: "table",
    leadingTrivia,
    rawSource,
    dirty: false,
    placement,
    caption: cap ? cap.value : null,
    label: lbl ? lbl.value.trim() : null,
    colSpec,
    booktabs,
    headers: parsedGrid[0] ?? [],
    rows: parsedGrid.slice(1),
    rawBody: null,
  };
}

const KNOWN_TOP_RAW_MACROS = new Set([
  "maketitle",
  "bibliographystyle",
  "bibliography",
  "tableofcontents",
  "listoffigures",
  "listoftables",
  "input",
  "include",
  "newpage",
  "clearpage",
  "appendix",
  "label",
]);

function startsBlockBoundary(body: string, pos: number): boolean {
  if (pos >= body.length) return true;
  if (body[pos] === "%" && !isEscaped(body, pos)) return true;
  const rest = body.slice(pos);
  if (rest.startsWith("\\[") || rest.startsWith("$$")) return true;
  if (/^\\(?:sub){0,2}section\*?\{/.test(rest)) return true;
  if (/^\\begin\{[^}]+\}/.test(rest)) return true;
  if (/^\\par\b/.test(rest)) return true;
  const cmd = rest.match(/^\\([a-zA-Z]+)\b/);
  if (cmd && KNOWN_TOP_RAW_MACROS.has(cmd[1])) return true;
  return false;
}

/**
 * Parses a LaTeX `.tex` document into a lossless VisualDocument structure.
 */
export function parseLatexToVisual(source: string): VisualDocument {
  const beginDocIdx = findUncommentedToken(source, "\\begin{document}");
  let hasDocumentEnv = false;
  let preamble = "";
  let body = source;
  let postamble = "";

  if (beginDocIdx !== -1) {
    const bodyStart = beginDocIdx + "\\begin{document}".length;
    const endDocIdx = findUncommentedToken(source, "\\end{document}", bodyStart);
    if (endDocIdx !== -1) {
      hasDocumentEnv = true;
      preamble = source.slice(0, bodyStart);
      body = source.slice(bodyStart, endDocIdx);
      postamble = source.slice(endDocIdx);
    }
  }

  const blocks: VisualBlockNode[] = [];
  let pos = 0;
  let seq = 1;
  const nextId = () => `blk-${seq++}`;

  while (pos < body.length) {
    const triviaStart = pos;
    while (pos < body.length && /[ \t\r\n]/.test(body[pos])) {
      pos++;
    }
    const leadingTrivia = body.slice(triviaStart, pos);
    if (pos >= body.length) {
      const trailingTrivia = body.slice(triviaStart);
      return { hasDocumentEnv, preamble, blocks, trailingTrivia, postamble };
    }

    const rest = body.slice(pos);

    // 1. Comment-only line -> rawBlock preserving exact comment text
    if (body[pos] === "%") {
      const nl = body.indexOf("\n", pos);
      const end = nl === -1 ? body.length : nl;
      const rawSource = body.slice(pos, end);
      blocks.push({ id: nextId(), type: "rawBlock", leadingTrivia, rawSource, dirty: false, raw: rawSource });
      pos = end;
      continue;
    }

    // 2. Section / Subsection / Subsubsection (with optional * and trailing \label{...})
    const secMatch = rest.match(/^\\((?:sub){0,2}section)(\*?)\{/);
    if (secMatch) {
      const cmd = secMatch[1];
      const starred = secMatch[2] === "*";
      const braceStart = pos + cmd.length + secMatch[2].length + 1;
      const grp = readBalancedGroup(body, braceStart);
      if (grp) {
        let end = grp.end;
        let label: string | null = null;
        const after = body.slice(end);
        const lblPrefix = after.match(/^(\s*)\\label\{/);
        if (lblPrefix) {
          const lblGrp = readBalancedGroup(body, end + lblPrefix[1].length + "\\label".length);
          if (lblGrp) {
            label = lblGrp.content.trim();
            end = lblGrp.end;
          }
        }
        const level: 1 | 2 | 3 = cmd === "section" ? 1 : cmd === "subsection" ? 2 : 3;
        blocks.push({
          id: nextId(),
          type: "section",
          leadingTrivia,
          rawSource: body.slice(pos, end),
          dirty: false,
          level,
          starred,
          inlines: parseInlineLatex(grp.content),
          label,
        });
        pos = end;
        continue;
      }
    }

    // 3. Display math \[...\] or $$...$$
    if (rest.startsWith("\\[")) {
      const closeIdx = findUncommentedToken(body, "\\]", pos + 2);
      if (closeIdx !== -1) {
        const end = closeIdx + 2;
        const rawSource = body.slice(pos, end);
        blocks.push({
          id: nextId(),
          type: "equation",
          leadingTrivia,
          rawSource,
          dirty: false,
          env: "\\[",
          latex: body.slice(pos + 2, closeIdx).trim(),
          label: null,
        });
        pos = end;
        continue;
      }
    }
    if (rest.startsWith("$$")) {
      const closeIdx = findUncommentedToken(body, "$$", pos + 2);
      if (closeIdx !== -1) {
        const end = closeIdx + 2;
        const rawSource = body.slice(pos, end);
        blocks.push({
          id: nextId(),
          type: "equation",
          leadingTrivia,
          rawSource,
          dirty: false,
          env: "$$",
          latex: body.slice(pos + 2, closeIdx).trim(),
          label: null,
        });
        pos = end;
        continue;
      }
    }

    // 4. Environments \begin{env}...\end{env}
    const envMatch = rest.match(/^\\begin\{([^}]+)\}/);
    if (envMatch) {
      const envName = envMatch[1];
      const headerEnd = pos + envMatch[0].length;
      const bounds = findMatchingEnvEnd(body, envName, headerEnd);
      if (bounds) {
        const rawSource = body.slice(pos, bounds.fullEnd);
        let inner = body.slice(headerEnd, bounds.bodyEnd);

        if (envName === "itemize" || envName === "enumerate") {
          blocks.push(parseListBlock(nextId(), leadingTrivia, rawSource, envName === "enumerate", inner));
          pos = bounds.fullEnd;
          continue;
        }

        if (
          envName === "equation" ||
          envName === "equation*" ||
          envName === "align" ||
          envName === "align*" ||
          envName === "gather" ||
          envName === "gather*"
        ) {
          const lbl = extractCommandArg(inner, "label");
          const strippedLatex = lbl
            ? inner.replace(/\\label\{[^}]*\}/, "").trim()
            : inner.trim();
          blocks.push({
            id: nextId(),
            type: "equation",
            leadingTrivia,
            rawSource,
            dirty: false,
            env: envName,
            latex: strippedLatex,
            label: lbl ? lbl.value.trim() : null,
          });
          pos = bounds.fullEnd;
          continue;
        }

        if (envName === "figure" || envName === "table") {
          let placement = "";
          if (inner.startsWith("[")) {
            const opt = readBalancedGroup(inner, 0, "[", "]");
            if (opt) {
              placement = opt.content;
              inner = inner.slice(opt.end);
            }
          }
          if (envName === "figure") {
            blocks.push(parseFigureBlock(nextId(), leadingTrivia, rawSource, placement, inner));
          } else {
            blocks.push(parseTableBlock(nextId(), leadingTrivia, rawSource, placement, inner));
          }
          pos = bounds.fullEnd;
          continue;
        }

        // Unsupported environment (abstract, IEEEkeywords, center, theorem, etc.) -> lossless rawBlock
        blocks.push({
          id: nextId(),
          type: "rawBlock",
          leadingTrivia,
          rawSource,
          dirty: false,
          raw: rawSource,
        });
        pos = bounds.fullEnd;
        continue;
      }
    }

    // 5. Known standalone block macros (\maketitle, \bibliography{...}, \input{...}, \par, etc.)
    const topMacro = rest.match(/^\\([a-zA-Z]+)\b/);
    if (topMacro && (KNOWN_TOP_RAW_MACROS.has(topMacro[1]) || topMacro[1] === "par")) {
      let end = pos + 1 + topMacro[1].length;
      while (body[end] === "[") {
        const opt = readBalancedGroup(body, end, "[", "]");
        if (!opt) break;
        end = opt.end;
      }
      while (body[end] === "{") {
        const grp = readBalancedGroup(body, end);
        if (!grp) break;
        end = grp.end;
      }
      const rawSource = body.slice(pos, end);
      blocks.push({
        id: nextId(),
        type: "rawBlock",
        leadingTrivia,
        rawSource,
        dirty: false,
        raw: rawSource,
      });
      pos = end;
      continue;
    }

    // 6. Prose paragraph up to blank line, comment line, or next block boundary
    const paraStart = pos;
    while (pos < body.length) {
      if (body[pos] === "\n") {
        // Blank line terminates paragraph (allowing spaces/tabs on blank line)
        const afterNl = body.slice(pos + 1);
        const blankMatch = afterNl.match(/^[ \t]*\r?\n/);
        if (blankMatch) {
          break;
        }
        // Check if next non-space token starts a block construct
        const lineContentStart = pos + 1 + (afterNl.match(/^[ \t]*/)?.[0].length ?? 0);
        if (startsBlockBoundary(body, lineContentStart)) {
          break;
        }
      } else if (pos > paraStart && startsBlockBoundary(body, pos)) {
        break;
      }
      pos++;
    }

    const rawSource = body.slice(paraStart, pos);
    blocks.push({
      id: nextId(),
      type: "paragraph",
      leadingTrivia,
      rawSource,
      dirty: false,
      inlines: parseInlineLatex(rawSource),
    });
  }

  return { hasDocumentEnv, preamble, blocks, trailingTrivia: "", postamble };
}

export function serializeVisualBlock(block: VisualBlockNode, options: { forceReserialize?: boolean } = {}): string {
  if (!block.dirty && !options.forceReserialize) {
    return block.rawSource;
  }

  switch (block.type) {
    case "rawBlock":
      return block.raw;
    case "section": {
      const cmd = block.level === 1 ? "section" : block.level === 2 ? "subsection" : "subsubsection";
      const star = block.starred ? "*" : "";
      const lbl = block.label ? `\\label{${block.label}}` : "";
      return `\\${cmd}${star}{${serializeInlineLatex(block.inlines)}}${lbl}`;
    }
    case "paragraph":
      return serializeInlineLatex(block.inlines);
    case "list": {
      const env = block.ordered ? "enumerate" : "itemize";
      const items = block.items.map((item) => `  \\item ${serializeInlineLatex(item)}`).join("\n");
      return `\\begin{${env}}\n${items}\n\\end{${env}}`;
    }
    case "equation": {
      if (block.env === "\\[") return `\\[\n${block.latex}\n\\]`;
      if (block.env === "$$") return `$$\n${block.latex}\n$$`;
      const lbl = block.label ? `\n  \\label{${block.label}}` : "";
      return `\\begin{${block.env}}${lbl}\n  ${block.latex}\n\\end{${block.env}}`;
    }
    case "figure": {
      const opt = block.placement ? `[${block.placement}]` : "";
      if (block.rawBody !== null) {
        return `\\begin{figure}${opt}${block.rawBody}\\end{figure}`;
      }
      const lines: string[] = [`\\begin{figure}${opt}`];
      if (block.centered) lines.push("  \\centering");
      if (block.imagePath) {
        const w = block.widthSpec ? `[${block.widthSpec}]` : "";
        lines.push(`  \\includegraphics${w}{${block.imagePath}}`);
      }
      if (block.caption !== null) lines.push(`  \\caption{${block.caption}}`);
      if (block.label) lines.push(`  \\label{${block.label}}`);
      lines.push("\\end{figure}");
      return lines.join("\n");
    }
    case "table": {
      const opt = block.placement ? `[${block.placement}]` : "";
      if (block.rawBody !== null) {
        return `\\begin{table}${opt}${block.rawBody}\\end{table}`;
      }
      const lines: string[] = [`\\begin{table}${opt}`];
      if (block.caption !== null) lines.push(`  \\caption{${block.caption}}`);
      if (block.label) lines.push(`  \\label{${block.label}}`);
      lines.push(`  \\begin{tabular}{${block.colSpec}}`);
      lines.push(block.booktabs ? "    \\toprule" : "    \\hline");
      if (block.headers.length > 0) {
        lines.push(`    ${block.headers.join(" & ")} \\\\`);
        lines.push(block.booktabs ? "    \\midrule" : "    \\hline");
      }
      for (const row of block.rows) {
        lines.push(`    ${row.join(" & ")} \\\\`);
      }
      lines.push(block.booktabs ? "    \\bottomrule" : "    \\hline");
      lines.push("  \\end{tabular}");
      lines.push("\\end{table}");
      return lines.join("\n");
    }
  }
}

/**
 * Serializes a VisualDocument back to LaTeX. Untouched blocks preserve byte-for-byte original formatting.
 */
export function serializeVisualToLatex(
  doc: VisualDocument,
  options: { forceReserialize?: boolean } = {}
): string {
  const serializedBlocks = doc.blocks
    .map((block) => `${block.leadingTrivia}${serializeVisualBlock(block, options)}`)
    .join("");
  return `${doc.preamble}${serializedBlocks}${doc.trailingTrivia}${doc.postamble}`;
}

/**
 * Updates a block by id and marks ONLY that block dirty so surrounding blocks stay byte-identical.
 */
export function updateVisualBlock<T extends VisualBlockNode>(
  doc: VisualDocument,
  blockId: string,
  updater: (block: VisualBlockNode) => T
): VisualDocument {
  return {
    ...doc,
    blocks: doc.blocks.map((block) =>
      block.id === blockId ? { ...updater(block), dirty: true } : block
    ),
  };
}
