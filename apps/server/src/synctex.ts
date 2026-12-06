import path from "node:path";

const SP_PER_BP = 65781.76;

export interface SyncTexNode {
  page: number;
  file: string;
  line: number;
  column: number;
  kind: "hbox" | "point";
  xPt: number;
  topPt: number;
  widthPt: number;
  heightPt: number;
  yPt: number;
}

export interface SyncTexIndex {
  entryFile: string;
  nodes: SyncTexNode[];
}

export interface ForwardSyncMatch {
  found: true;
  page: number;
  file: string;
  line: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
}

export interface ReverseSyncMatch {
  found: true;
  file: string;
  line: number;
  column: number;
}

function mapInputPath(rawPath: string, stageDir: string): string | null {
  const cleaned = rawPath.trim();
  if (!cleaned) return null;

  const normStage = stageDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const normRaw = cleaned.replace(/\\/g, "/");

  // Windows path case-insensitive prefix check against staged temp dir
  if (normRaw.toLowerCase().startsWith(normStage.toLowerCase() + "/")) {
    return normRaw.slice(normStage.length + 1);
  }
  const rel = path.relative(stageDir, cleaned).replace(/\\/g, "/");
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel;
  }
  // Ignore external cache/system files outside workspace
  return null;
}

/**
 * Parses decompressed SyncTeX v1 text emitted by `tectonic --synctex`.
 */
export function parseSyncTexContent(text: string, stageDir: string, entryFile: string): SyncTexIndex {
  const inputs = new Map<number, string>();
  const nodes: SyncTexNode[] = [];
  let unit = 1;
  let magnification = 1000;
  let xOffset = 0;
  let yOffset = 0;
  let currentPage = 0;
  let inContent = false;

  const inputRe = /^Input:(\d+):(.*)$/;
  const boxRe = /^([h(])(\d+),(\d+)(?:,(\d+))?:(-?\d+),(-?\d+):(-?\d+),(-?\d+),(-?\d+)/;
  const ptRe = /^([gx$k])(\d+),(\d+)(?:,(\d+))?:(-?\d+),(-?\d+)/;

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    if (!inContent) {
      if (rawLine === "Content:") {
        inContent = true;
        continue;
      }
      const im = inputRe.exec(rawLine);
      if (im) {
        const mapped = mapInputPath(im[2], stageDir);
        if (mapped) inputs.set(Number(im[1]), mapped);
        continue;
      }
      if (rawLine.startsWith("Unit:")) {
        unit = Number(rawLine.slice(5)) || 1;
      } else if (rawLine.startsWith("Magnification:")) {
        magnification = Number(rawLine.slice(14)) || 1000;
      } else if (rawLine.startsWith("X Offset:")) {
        xOffset = Number(rawLine.slice(9)) || 0;
      } else if (rawLine.startsWith("Y Offset:")) {
        yOffset = Number(rawLine.slice(9)) || 0;
      }
      continue;
    }

    if (!rawLine) continue;
    const ch = rawLine[0];
    if (ch === "{") {
      currentPage = Number(rawLine.slice(1)) || currentPage;
      continue;
    }
    if (ch === "}") {
      currentPage = 0;
      continue;
    }
    if (currentPage <= 0) continue;

    const scale = (unit * (magnification / 1000)) / SP_PER_BP;

    if (ch === "h" || ch === "(") {
      const m = boxRe.exec(rawLine);
      if (!m) continue;
      const file = inputs.get(Number(m[2]));
      if (!file) continue;
      const line = Math.max(1, Number(m[3]) || 1);
      const column = Math.max(1, (Number(m[4]) || 0) + 1);
      const xPt = (Number(m[5]) + xOffset) * scale;
      const baselinePt = (Number(m[6]) + yOffset) * scale;
      const widthPt = Math.max(6, Number(m[7]) * scale);
      const heightAbovePt = Math.max(8, Number(m[8]) * scale);
      const depthBelowPt = Math.max(0, Number(m[9]) * scale);
      const topPt = Math.max(0, baselinePt - heightAbovePt);
      const heightPt = heightAbovePt + depthBelowPt;

      nodes.push({
        page: currentPage,
        file,
        line,
        column,
        kind: "hbox",
        xPt,
        topPt,
        widthPt,
        heightPt,
        yPt: baselinePt,
      });
      continue;
    }

    if (ch === "g" || ch === "x" || ch === "$" || ch === "k") {
      const m = ptRe.exec(rawLine);
      if (!m) continue;
      const file = inputs.get(Number(m[2]));
      if (!file) continue;
      const line = Math.max(1, Number(m[3]) || 1);
      const column = Math.max(1, (Number(m[4]) || 0) + 1);
      const xPt = (Number(m[5]) + xOffset) * scale;
      const yPt = (Number(m[6]) + yOffset) * scale;

      nodes.push({
        page: currentPage,
        file,
        line,
        column,
        kind: "point",
        xPt,
        topPt: Math.max(0, yPt - 10),
        widthPt: 24,
        heightPt: 14,
        yPt,
      });
    }
  }

  return { entryFile, nodes };
}

function filesMatch(nodeFile: string, queryFile: string): boolean {
  const a = nodeFile.replace(/\\/g, "/").toLowerCase();
  const b = queryFile.replace(/\\/g, "/").toLowerCase();
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/**
 * Finds the source `(file, line)` corresponding to a click on `(page, xPt, yPt)` in the PDF.
 */
export function reverseSyncLookup(
  index: SyncTexIndex | null,
  page: number,
  xPt: number,
  yPt: number
): ReverseSyncMatch | { found: false } {
  if (!index || index.nodes.length === 0) return { found: false };
  const pageNodes = index.nodes.filter((n) => n.page === page);
  if (pageNodes.length === 0) return { found: false };

  let best: SyncTexNode | null = null;
  let bestScore = Infinity;

  for (const n of pageNodes) {
    const dx = Math.max(0, n.xPt - xPt, xPt - (n.xPt + n.widthPt));
    const dy = Math.max(0, n.topPt - yPt, yPt - (n.topPt + n.heightPt));
    const inside = dx === 0 && dy === 0;
    // Prefer exact enclosing compact boxes first, otherwise closest weighted point distance
    const distScore = inside
      ? (n.kind === "hbox" ? n.widthPt * n.heightPt * 0.0001 : 0.01)
      : Math.hypot(dx * 0.5, dy * 2.5) + 100;

    if (distScore < bestScore) {
      bestScore = distScore;
      best = n;
    }
  }

  if (!best) return { found: false };
  return { found: true, file: best.file, line: best.line, column: best.column };
}

/**
 * Finds the PDF page and bounding box corresponding to `(file, line)` in the editor.
 */
export function forwardSyncLookup(
  index: SyncTexIndex | null,
  file: string,
  line: number
): ForwardSyncMatch | { found: false } {
  if (!index || index.nodes.length === 0) return { found: false };
  const fileNodes = index.nodes.filter((n) => filesMatch(n.file, file));
  const pool = fileNodes.length > 0 ? fileNodes : index.nodes;

  let bestLineDist = Infinity;
  for (const n of pool) {
    const d = Math.abs(n.line - line);
    if (d < bestLineDist) bestLineDist = d;
  }

  const lineMatches = pool.filter((n) => Math.abs(n.line - line) === bestLineDist);
  if (lineMatches.length === 0) return { found: false };

  // Prefer hbox spans over single points, on the first matching page
  const targetPage = lineMatches[0].page;
  const onPage = lineMatches.filter((n) => n.page === targetPage);
  const hboxes = onPage.filter((n) => n.kind === "hbox");
  const picked = hboxes.length > 0 ? hboxes : onPage;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of picked) {
    if (b.xPt < minX) minX = b.xPt;
    if (b.topPt < minY) minY = b.topPt;
    if (b.xPt + b.widthPt > maxX) maxX = b.xPt + b.widthPt;
    if (b.topPt + b.heightPt > maxY) maxY = b.topPt + b.heightPt;
  }

  return {
    found: true,
    page: targetPage,
    file: picked[0].file,
    line: picked[0].line,
    xPt: minX,
    yPt: minY,
    widthPt: Math.max(18, maxX - minX),
    heightPt: Math.max(12, maxY - minY),
  };
}
