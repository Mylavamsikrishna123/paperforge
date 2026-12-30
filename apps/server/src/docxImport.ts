import { decodeZip } from "./zip.ts";

export type DocxChangeKind = "insert" | "delete" | "replace";

export interface DocxRawChange {
  id: string;
  kind: DocxChangeKind;
  author: string;
  date: string;
  oldText: string;
  newText: string;
  beforeContext: string;
  afterContext: string;
}

export interface DocxComment {
  id: string;
  author: string;
  date: string;
  text: string;
  anchorText: string;
}

export interface DocxMatchedHunk {
  id: string;
  file: string;
  line: number;
  kind: DocxChangeKind;
  author: string;
  date: string;
  oldText: string;
  newText: string;
  startOffset: number;
  endOffset: number;
  contextPreview: string;
}

export interface DocxUnmatchedChange {
  id: string;
  kind: DocxChangeKind;
  author: string;
  date: string;
  oldText: string;
  newText: string;
  context: string;
  reason: string;
}

export interface DocxImportAnalysis {
  matched: DocxMatchedHunk[];
  unmatched: DocxUnmatchedChange[];
  comments: DocxComment[];
}

function decodeXml(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");
}

function getAttr(attrs: string, name: string): string {
  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, "i"));
  return m ? decodeXml(m[1]) : "";
}

function extractTagText(xml: string, tagName: string): string {
  const out: string[] = [];
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push(decodeXml(m[1]));
  }
  return out.join("");
}

function parseCommentsXml(commentsXml: string | undefined): Map<string, { author: string; date: string; text: string }> {
  const map = new Map<string, { author: string; date: string; text: string }>();
  if (!commentsXml) return map;
  const re = /<w:comment\b([^>]*)>([\s\S]*?)<\/w:comment>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(commentsXml)) !== null) {
    const attrs = m[1];
    const body = m[2];
    const id = getAttr(attrs, "w:id") || getAttr(attrs, "id");
    if (!id) continue;
    map.set(id, {
      author: getAttr(attrs, "w:author") || "Reviewer",
      date: getAttr(attrs, "w:date") || "",
      text: extractTagText(body, "w:t").trim(),
    });
  }
  return map;
}

type Segment =
  | { type: "plain"; text: string }
  | { type: "ins"; author: string; date: string; text: string }
  | { type: "del"; author: string; date: string; text: string };

function tokenizeParagraph(pXml: string): Segment[] {
  const segments: Segment[] = [];
  // Match top-level <w:ins ...>...</w:ins>, <w:del ...>...</w:del>, or <w:r ...>...</w:r> in order
  const re = /<(w:ins|w:del|w:r)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pXml)) !== null) {
    const tag = m[1];
    const attrs = m[2];
    const inner = m[3];
    if (tag === "w:ins") {
      const text = extractTagText(inner, "w:t");
      if (text) {
        segments.push({
          type: "ins",
          author: getAttr(attrs, "w:author") || "Reviewer",
          date: getAttr(attrs, "w:date") || "",
          text,
        });
      }
    } else if (tag === "w:del") {
      const text = extractTagText(inner, "w:delText");
      if (text) {
        segments.push({
          type: "del",
          author: getAttr(attrs, "w:author") || "Reviewer",
          date: getAttr(attrs, "w:date") || "",
          text,
        });
      }
    } else {
      const text = extractTagText(inner, "w:t");
      if (text) segments.push({ type: "plain", text });
    }
  }
  return segments;
}

export function parseDocxXmlTrackChanges(
  documentXml: string,
  commentsXml?: string
): { changes: DocxRawChange[]; comments: DocxComment[] } {
  const changes: DocxRawChange[] = [];
  const commentMeta = parseCommentsXml(commentsXml);
  const comments: DocxComment[] = [];
  const seenCommentIds = new Set<string>();

  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pm: RegExpExecArray | null;
  let idx = 0;

  while ((pm = pRe.exec(documentXml)) !== null) {
    const pXml = pm[1];
    const segs = tokenizeParagraph(pXml);

    for (let i = 0; i < segs.length; i++) {
      const cur = segs[i];
      if (cur.type === "plain") continue;

      const beforeText = segs
        .slice(0, i)
        .filter((s) => s.type !== "ins")
        .map((s) => s.text)
        .join("");
      const beforeContext = beforeText.slice(-40);

      // Coalesce adjacent del + ins into a single replace hunk
      const next = segs[i + 1];
      if (cur.type === "del" && next && next.type === "ins") {
        const afterText = segs
          .slice(i + 2)
          .filter((s) => s.type !== "ins")
          .map((s) => s.text)
          .join("");
        idx++;
        changes.push({
          id: `chg-${idx}`,
          kind: "replace",
          author: next.author || cur.author,
          date: next.date || cur.date,
          oldText: cur.text,
          newText: next.text,
          beforeContext,
          afterContext: afterText.slice(0, 40),
        });
        i++; // skip consumed ins
        continue;
      }

      const afterText = segs
        .slice(i + 1)
        .filter((s) => s.type !== "ins")
        .map((s) => s.text)
        .join("");
      idx++;
      changes.push({
        id: `chg-${idx}`,
        kind: cur.type === "ins" ? "insert" : "delete",
        author: cur.author,
        date: cur.date,
        oldText: cur.type === "del" ? cur.text : "",
        newText: cur.type === "ins" ? cur.text : "",
        beforeContext,
        afterContext: afterText.slice(0, 40),
      });
    }

    // Extract comment anchors inside this paragraph
    const rangeRe = /<w:commentRangeStart\b[^>]*w:id="([^"]+)"[^>]*\/>([\s\S]*?)<w:commentRangeEnd\b[^>]*w:id="\1"[^>]*\/>/g;
    let cm: RegExpExecArray | null;
    while ((cm = rangeRe.exec(pXml)) !== null) {
      const cid = decodeXml(cm[1]);
      const meta = commentMeta.get(cid);
      if (!meta || seenCommentIds.has(cid)) continue;
      seenCommentIds.add(cid);
      comments.push({
        id: cid,
        author: meta.author,
        date: meta.date,
        text: meta.text,
        anchorText: extractTagText(cm[2], "w:t").trim(),
      });
    }
  }

  for (const [cid, meta] of commentMeta.entries()) {
    if (!seenCommentIds.has(cid)) {
      comments.push({ id: cid, author: meta.author, date: meta.date, text: meta.text, anchorText: "" });
    }
  }

  return { changes, comments };
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

function isProtectedLatexSpan(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 60), start);
  const target = text.slice(start, end);
  if (/\\(?:cite|ref|eqref|autoref|label|begin|end|usepackage|input|include)\s*\{[^}]*$/.test(before)) {
    return true;
  }
  if (/\\(?:cite|ref|label|begin|end)\b|\$/.test(target)) return true;
  return false;
}

export function alignDocxChangesToTexFiles(
  texFiles: Array<{ path: string; content: string }>,
  parsed: { changes: DocxRawChange[]; comments: DocxComment[] }
): DocxImportAnalysis {
  const matched: DocxMatchedHunk[] = [];
  const unmatched: DocxUnmatchedChange[] = [];

  for (const chg of parsed.changes) {
    let bestMatch: DocxMatchedHunk | null = null;
    let ambiguous = false;

    for (const file of texFiles) {
      const content = file.content;
      if (chg.kind === "delete" || chg.kind === "replace") {
        const needle = chg.oldText;
        if (!needle) continue;
        const occurrences: number[] = [];
        let pos = 0;
        while ((pos = content.indexOf(needle, pos)) !== -1) {
          occurrences.push(pos);
          pos += Math.max(1, needle.length);
        }
        const candidates = occurrences.filter((idx) => {
          if (isProtectedLatexSpan(content, idx, idx + needle.length)) return false;
          if (occurrences.length === 1) return true;
          const bSlice = content.slice(Math.max(0, idx - chg.beforeContext.length), idx);
          const aSlice = content.slice(idx + needle.length, idx + needle.length + chg.afterContext.length);
          const bMatch = !chg.beforeContext || bSlice.endsWith(chg.beforeContext.slice(-12));
          const aMatch = !chg.afterContext || aSlice.startsWith(chg.afterContext.slice(0, 12));
          return bMatch && aMatch;
        });

        if (candidates.length === 1 && !bestMatch) {
          const idx = candidates[0];
          bestMatch = {
            id: chg.id,
            file: file.path,
            line: lineNumberAt(content, idx),
            kind: chg.kind,
            author: chg.author,
            date: chg.date,
            oldText: chg.oldText,
            newText: chg.newText,
            startOffset: idx,
            endOffset: idx + needle.length,
            contextPreview: content.slice(Math.max(0, idx - 24), Math.min(content.length, idx + needle.length + 24)),
          };
        } else if (candidates.length > 1 || (candidates.length === 1 && bestMatch)) {
          ambiguous = true;
        }
      } else {
        // insert: anchor using beforeContext + afterContext
        const bKey = chg.beforeContext.slice(-18);
        const aKey = chg.afterContext.slice(0, 18);
        const anchor = `${bKey}${aKey}`;
        if (anchor.trim().length < 6) continue;
        const firstIdx = content.indexOf(anchor);
        const secondIdx = firstIdx !== -1 ? content.indexOf(anchor, firstIdx + 1) : -1;
        if (firstIdx !== -1 && secondIdx === -1) {
          const insertAt = firstIdx + bKey.length;
          if (!isProtectedLatexSpan(content, insertAt, insertAt)) {
            if (bestMatch) {
              ambiguous = true;
            } else {
              bestMatch = {
                id: chg.id,
                file: file.path,
                line: lineNumberAt(content, insertAt),
                kind: "insert",
                author: chg.author,
                date: chg.date,
                oldText: "",
                newText: chg.newText,
                startOffset: insertAt,
                endOffset: insertAt,
                contextPreview: content.slice(Math.max(0, insertAt - 24), Math.min(content.length, insertAt + 24)),
              };
            }
          }
        }
      }
    }

    if (bestMatch && !ambiguous) {
      matched.push(bestMatch);
    } else {
      unmatched.push({
        id: chg.id,
        kind: chg.kind,
        author: chg.author,
        date: chg.date,
        oldText: chg.oldText,
        newText: chg.newText,
        context: `${chg.beforeContext}[${chg.oldText || chg.newText}]${chg.afterContext}`.trim(),
        reason: ambiguous
          ? "Multiple matching locations in LaTeX source; review manually."
          : "Context spans LaTeX macros/equations or was not found verbatim.",
      });
    }
  }

  return { matched, unmatched, comments: parsed.comments };
}

export function analyzeDocxBuffer(
  docxBuffer: Buffer,
  texFiles: Array<{ path: string; content: string }>
): DocxImportAnalysis {
  const entries = decodeZip(docxBuffer);
  const docEntry = entries.find((e) => e.name === "word/document.xml" || e.name === "document.xml");
  if (!docEntry) {
    throw new Error("Invalid .docx archive: missing word/document.xml");
  }
  const commentsEntry = entries.find((e) => e.name === "word/comments.xml" || e.name === "comments.xml");
  const parsed = parseDocxXmlTrackChanges(
    docEntry.data.toString("utf8"),
    commentsEntry?.data.toString("utf8")
  );
  return alignDocxChangesToTexFiles(texFiles, parsed);
}

export function applyDocxHunksToTex(texContent: string, hunks: DocxMatchedHunk[]): string {
  const sorted = [...hunks].sort((a, b) => b.startOffset - a.startOffset);
  let next = texContent;
  for (const h of sorted) {
    if (next.slice(h.startOffset, h.endOffset) !== h.oldText) {
      throw new Error(`Hunk ${h.id} offset mismatch at ${h.file}:${h.line}`);
    }
    next = `${next.slice(0, h.startOffset)}${h.newText}${next.slice(h.endOffset)}`;
  }
  return next;
}
