import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { appendBibEntry, resolveCitationQuery } from "./citations.ts";
import { analyzeDocxBuffer } from "./docxImport.ts";
import {
  CommentInputError,
  addProjectComment,
  deleteProjectComment,
  loadProjectComments,
  replyToProjectComment,
  setProjectCommentResolved,
} from "./comments.ts";
import {
  compileLatexProject,
  exportDocxProject,
  LATEX_ENGINES,
  probeBinary,
  probeEngines,
  type RequestedEngine,
} from "./compiler.ts";
import {
  GitInputError,
  commitProjectChanges,
  configureGitRemote,
  ensureProjectGitRepo,
  getCommitDiff,
  getConflictedFileDetails,
  getGitStatus,
  pullAndMergeRemote,
  pushGitBranch,
  resolveConflictedFile,
  restoreCommitVersion,
  type ConflictChoice,
} from "./git.ts";
import { PathSecurityError, isLoopbackRequest, isPathInsideRoot, safeResolveInside } from "./security.ts";
import { forwardSyncLookup, reverseSyncLookup, type SyncTexIndex } from "./synctex.ts";
import { TEMPLATE_CATALOG, applyStarterTemplate } from "./templates.ts";
import { ZipFormatError, decodeZip, encodeZip, formatZipBytes } from "./zip.ts";

const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MAX_ASSET_BYTES = 10 * 1024 * 1024;
const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const SKIPPED_DIRS = new Set(["node_modules", ".git", "dist", "build", ".vite"]);
const EDITABLE_EXTS = new Set([".tex", ".bib", ".sty", ".cls", ".md", ".txt"]);
const FIGURE_ASSET_EXTS = new Set([".png", ".jpg", ".jpeg", ".pdf", ".svg", ".eps"]);
const BUILD_ARTIFACT_EXTS = new Set([".aux", ".log", ".out", ".toc", ".bbl", ".blg", ".fls", ".fdb_latexmk"]);

const DEFAULT_MAIN_TEX = String.raw`\documentclass[11pt]{article}
\usepackage[margin=1in]{geometry}
\usepackage{amsmath,amssymb}

\title{Local-First Scientific Writing with PaperForge}
\author{Your Name}
\date{\today}

\begin{document}
\maketitle

\begin{abstract}
Write LaTeX cleanly in your local project folder, compile to PDF via Tectonic on save, and keep every revision under Git.
\end{abstract}

\section{Introduction}
Edit this manuscript on the left and press \texttt{Ctrl+S} (or click \textbf{Compile}) to refresh the compiled PDF on the right.

\begin{equation}
  \mathcal{L}(\theta) = \frac{1}{N}\sum_{i=1}^{N} \| f_\theta(x_i) - y_i \|_2^2
\end{equation}

\section{References Example}
See Section~\ref{sec:next} or add citations in \texttt{references.bib} \cite{knuth1984}.

\section{Next Steps}\label{sec:next}
Export cleanly to Word (\texttt{.docx}) via Pandoc in Week 2.

\bibliographystyle{plain}
\bibliography{references}
\end{document}
`;

const DEFAULT_BIB = String.raw`@book{knuth1984,
  author    = {Donald E. Knuth},
  title     = {The TeXbook},
  publisher = {Addison-Wesley},
  year      = {1984}
}
`;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".eps": "application/postscript",
  ".pdf": "application/pdf",
};

export async function ensureStarterProject(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  const entries = await fs.readdir(dir);
  if (entries.length === 0) {
    await fs.writeFile(path.join(dir, "main.tex"), DEFAULT_MAIN_TEX, "utf8");
    await fs.writeFile(path.join(dir, "references.bib"), DEFAULT_BIB, "utf8");
    await ensureProjectGitRepo(dir).catch(() => false);
  }
}

async function listProjectFiles(rootDir: string, relDir = ""): Promise<string[]> {
  const dirPath = relDir ? path.join(rootDir, relDir) : rootDir;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listProjectFiles(rootDir, rel)));
    } else if (entry.isFile() && EDITABLE_EXTS.has(path.extname(entry.name).toLowerCase())) {
      files.push(rel);
    }
  }
  return files.sort((a, b) => (a === "main.tex" ? -1 : b === "main.tex" ? 1 : a.localeCompare(b)));
}

export async function detectMainTex(rootDir: string, files: string[]): Promise<string | null> {
  const texFiles = files.filter((f) => f.toLowerCase().endsWith(".tex"));
  if (texFiles.length === 0) return null;

  let bestFile = texFiles[0];
  let bestScore = -1;
  for (const rel of texFiles) {
    let score = 0;
    if (!rel.includes("/")) score += 1;
    if (path.basename(rel).toLowerCase() === "main.tex") score += 1;
    try {
      const abs = await safeResolveInside(rootDir, rel);
      const head = (await fs.readFile(abs, "utf8")).slice(0, 8192);
      if (/\\documentclass\b/.test(head)) score += 4;
      if (/\\begin\{document\}/.test(head)) score += 2;
    } catch {
      // Unreadable file keeps structural score
    }
    if (score > bestScore) {
      bestScore = score;
      bestFile = rel;
    }
  }
  return bestFile;
}

async function listExportableFiles(rootDir: string, relDir = ""): Promise<string[]> {
  const dirPath = relDir ? path.join(rootDir, relDir) : rootDir;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listExportableFiles(rootDir, rel)));
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if (lower.endsWith(".synctex.gz") || BUILD_ARTIFACT_EXTS.has(path.extname(lower))) continue;
      files.push(rel);
    }
  }
  return files.sort();
}

async function clearWorkspaceForImport(rootDir: string): Promise<void> {
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
    await fs.rm(path.join(rootDir, entry.name), { recursive: true, force: true });
  }
}

async function readRawBody(
  req: http.IncomingMessage,
  maxBytes: number,
  formatLimitError?: (actualBytes: number, limitBytes: number, exact: boolean) => string
): Promise<Buffer> {
  const rawContentLength = req.headers["content-length"];
  const declaredBytes =
    typeof rawContentLength === "string" && /^\d+$/.test(rawContentLength.trim())
      ? Number.parseInt(rawContentLength.trim(), 10)
      : null;
  if (declaredBytes !== null && declaredBytes > maxBytes) {
    throw new BodyLimitError(
      formatLimitError ? formatLimitError(declaredBytes, maxBytes, true) : `Request exceeds ${maxBytes} bytes`
    );
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new BodyLimitError(
        formatLimitError ? formatLimitError(total, maxBytes, false) : `Request exceeds ${maxBytes} bytes`
      );
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const text = (await readRawBody(req, MAX_JSON_BYTES)).toString("utf8").trim();
  if (!text) return {};
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw new BadRequestError("JSON requests require Content-Type: application/json.");
  }
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BadRequestError("JSON payload must be an object");
  }
  return parsed as Record<string, unknown>;
}

class BadRequestError extends Error {
  readonly status = 400;
}

class BodyLimitError extends Error {
  readonly status = 413;
}

class RateLimitError extends Error {
  readonly status = 429;
}

function checkSlidingRateLimit(timestamps: number[], maxPerMin: number): void {
  const now = Date.now();
  const cutoff = now - 60_000;
  while (timestamps.length > 0 && timestamps[0] <= cutoff) {
    timestamps.shift();
  }
  if (timestamps.length >= maxPerMin) {
    throw new RateLimitError("Too many compile or export requests. Wait briefly and try again.");
  }
  timestamps.push(now);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const data = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(data.length),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(data);
}

export interface PaperForgeServerOptions {
  projectRoot: string;
  staticDir?: string;
  templatesDir?: string;
  tectonicBin?: string;
  tectonicPrefixArgs?: string[];
  pandocBin?: string;
  pandocPrefixArgs?: string[];
  compileTimeoutMs?: number;
  allowedOpenRoots?: string[];
  heavyRateLimitPerMin?: number;
  maxZipBytes?: number;
}

export function createPaperForgeServer(options: PaperForgeServerOptions): http.Server {
  const state: { projectRoot: string; lastSynctex: SyncTexIndex | null; activeCompile: AbortController | null } = {
    projectRoot: path.resolve(options.projectRoot),
    lastSynctex: null,
    activeCompile: null,
  };
  const templatesDir = options.templatesDir ? path.resolve(options.templatesDir) : undefined;
  const tectonicBin = options.tectonicBin;
  const tectonicPrefixArgs = options.tectonicPrefixArgs || [];
  const pandocBin = options.pandocBin;
  const pandocPrefixArgs = options.pandocPrefixArgs || [];
  const allowedOpenRoots = options.allowedOpenRoots?.map((r) => path.resolve(r));
  const heavyRateLimitPerMin = options.heavyRateLimitPerMin ?? 120;
  const heavyRequestTimestamps: number[] = [];

  return http.createServer(async (req, res) => {
    const method = (req.method || "GET").toUpperCase();
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    try {
      if (pathname.startsWith("/api/")) {
        const secFetchSite = typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"] : undefined;
        if (!isLoopbackRequest(req.headers.host, req.headers.origin, secFetchSite)) {
          sendJson(res, 403, { error: "Only loopback Host/Origin requests are permitted." });
          return;
        }

        if (method === "GET" && pathname === "/api/health") {
          const [engines, pandoc] = await Promise.all([
            probeEngines(tectonicBin),
            probeBinary("pandoc", pandocBin),
          ]);
          sendJson(res, 200, {
            ok: true,
            projectRoot: state.projectRoot,
            tectonic: engines.tectonic,
            pandoc,
            engines,
          });
          return;
        }

        if (method === "GET" && pathname === "/api/project/files") {
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          const exportable = await listExportableFiles(state.projectRoot);
          const assets = exportable.filter((rel) =>
            FIGURE_ASSET_EXTS.has(path.extname(rel).toLowerCase())
          );
          sendJson(res, 200, { projectRoot: state.projectRoot, files, entryFile, assets });
          return;
        }

        if (method === "GET" && pathname === "/api/project/file") {
          const relPath = reqUrl.searchParams.get("path") || "";
          const absPath = await safeResolveInside(state.projectRoot, relPath);
          const st = await fs.stat(absPath);
          if (!st.isFile()) {
            sendJson(res, 400, { error: `Not a regular file: ${relPath}` });
            return;
          }
          const content = await fs.readFile(absPath, "utf8");
          sendJson(res, 200, { path: relPath, content });
          return;
        }

        if (method === "GET" && pathname === "/api/project/asset") {
          const relPath = reqUrl.searchParams.get("path") || "";
          const ext = path.extname(relPath).toLowerCase();
          if (!FIGURE_ASSET_EXTS.has(ext)) {
            sendJson(res, 400, { error: `Unsupported figure asset extension: ${ext || "none"}` });
            return;
          }
          const absPath = await safeResolveInside(state.projectRoot, relPath);
          const st = await fs.stat(absPath);
          if (!st.isFile()) {
            sendJson(res, 400, { error: `Not a regular file: ${relPath}` });
            return;
          }
          const buf = await fs.readFile(absPath);
          const headers: Record<string, string> = {
            "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
            "Content-Length": String(buf.length),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          };
          if (ext === ".svg") {
            headers["Content-Security-Policy"] = "sandbox";
          }
          res.writeHead(200, headers);
          res.end(buf);
          return;
        }

        if (method === "POST" && pathname === "/api/project/asset") {
          const rawPath = reqUrl.searchParams.get("path") || "";
          const normalizedPath = rawPath.replace(/\\/g, "/").replace(/^\/+/, "");
          const ext = path.extname(normalizedPath).toLowerCase();
          if (!normalizedPath || !FIGURE_ASSET_EXTS.has(ext)) {
            sendJson(res, 400, { error: "Provide an image/figure asset path (.png, .jpg, .jpeg, .pdf, .svg, .eps)." });
            return;
          }
          const absPath = await safeResolveInside(state.projectRoot, normalizedPath);
          const payload = await readRawBody(req, MAX_ASSET_BYTES);
          if (payload.length === 0) {
            sendJson(res, 400, { error: "Uploaded asset file is empty." });
            return;
          }
          await fs.mkdir(path.dirname(absPath), { recursive: true });
          await fs.writeFile(absPath, payload);
          const exportable = await listExportableFiles(state.projectRoot);
          const assets = exportable.filter((rel) => FIGURE_ASSET_EXTS.has(path.extname(rel).toLowerCase()));
          sendJson(res, 200, { ok: true, path: normalizedPath, assets });
          return;
        }

        if (method === "PUT" && pathname === "/api/project/file") {
          const body = await readJsonBody(req);
          const relPath = String(body.path || "");
          if (typeof body.content !== "string") {
            sendJson(res, 400, { error: "Missing string 'content' field." });
            return;
          }
          const absPath = await safeResolveInside(state.projectRoot, relPath);
          await fs.mkdir(path.dirname(absPath), { recursive: true });
          await fs.writeFile(absPath, body.content, "utf8");
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          sendJson(res, 200, { ok: true, path: relPath, files, entryFile });
          return;
        }

        if (method === "POST" && pathname === "/api/project/file/rename") {
          const body = await readJsonBody(req);
          const oldPath = String(body.oldPath || "");
          const newPath = String(body.newPath || "");
          const absOld = await safeResolveInside(state.projectRoot, oldPath);
          const absNew = await safeResolveInside(state.projectRoot, newPath);
          await fs.access(absOld);
          let targetExists = false;
          try {
            await fs.access(absNew);
            targetExists = true;
          } catch {
            targetExists = false;
          }
          if (targetExists && absOld !== absNew) {
            sendJson(res, 409, { error: `Target file already exists: ${newPath}` });
            return;
          }
          await fs.mkdir(path.dirname(absNew), { recursive: true });
          await fs.rename(absOld, absNew);
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          sendJson(res, 200, { ok: true, oldPath, newPath, files, entryFile });
          return;
        }

        if (method === "DELETE" && pathname === "/api/project/file") {
          const relPath = reqUrl.searchParams.get("path") || "";
          const absPath = await safeResolveInside(state.projectRoot, relPath);
          const st = await fs.stat(absPath);
          if (!st.isFile()) {
            sendJson(res, 400, { error: `Not a regular file: ${relPath}` });
            return;
          }
          await fs.unlink(absPath);
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          sendJson(res, 200, { ok: true, path: relPath, files, entryFile });
          return;
        }

        if (method === "POST" && pathname === "/api/project/open") {
          const body = await readJsonBody(req);
          const rawDir = String(body.path || "").trim();
          if (!rawDir) {
            sendJson(res, 400, { error: "Provide a directory 'path' to open." });
            return;
          }
          const resolved = path.resolve(rawDir);
          if (path.dirname(resolved) === resolved) {
            throw new PathSecurityError("Opening the filesystem root is not permitted.");
          }
          const st = await fs.stat(resolved);
          if (!st.isDirectory()) {
            sendJson(res, 400, { error: `Not a directory: ${resolved}` });
            return;
          }
          if (allowedOpenRoots && allowedOpenRoots.length > 0) {
            let permitted = false;
            for (const root of allowedOpenRoots) {
              if (await isPathInsideRoot(root, resolved)) {
                permitted = true;
                break;
              }
            }
            if (!permitted) {
              throw new PathSecurityError("Requested directory is outside the allowed workspace root.");
            }
          }
          state.projectRoot = resolved;
          state.lastSynctex = null;
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          const exportable = await listExportableFiles(state.projectRoot);
          const assets = exportable.filter((rel) => FIGURE_ASSET_EXTS.has(path.extname(rel).toLowerCase()));
          sendJson(res, 200, { ok: true, projectRoot: state.projectRoot, files, entryFile, assets });
          return;
        }

        if (method === "GET" && pathname === "/api/project/export-zip") {
          const exportPaths = await listExportableFiles(state.projectRoot);
          const zipEntries = await Promise.all(
            exportPaths.map(async (rel) => {
              const abs = await safeResolveInside(state.projectRoot, rel);
              return { name: rel, data: await fs.readFile(abs) };
            })
          );
          const archive = encodeZip(zipEntries);
          const baseName = path.basename(state.projectRoot).replace(/[^a-zA-Z0-9._-]+/g, "-") || "paperforge-project";
          res.writeHead(200, {
            "Content-Type": "application/zip",
            "Content-Length": String(archive.length),
            "Content-Disposition": `attachment; filename="${baseName}.zip"`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(archive);
          return;
        }

        if (method === "POST" && pathname === "/api/project/import-zip") {
          const maxZipBytes = options.maxZipBytes ?? MAX_ZIP_BYTES;
          const rawZip = await readRawBody(req, maxZipBytes, (actual, limit, exact) =>
            exact
              ? `This zip is ${formatZipBytes(actual)} compressed; the limit is ${formatZipBytes(limit)}.`
              : `This zip is at least ${formatZipBytes(actual)} compressed; the limit is ${formatZipBytes(limit)}.`
          );
          const entries = decodeZip(rawZip, { maxCompressedBytes: maxZipBytes });
          if (entries.length === 0) {
            sendJson(res, 400, { error: "ZIP archive contains no importable files." });
            return;
          }
          // Validate all destination paths before modifying anything on disk
          const targets = await Promise.all(
            entries.map(async (entry) => ({
              absPath: await safeResolveInside(state.projectRoot, entry.name),
              data: entry.data,
            }))
          );
          if (reqUrl.searchParams.get("mode") !== "merge") {
            await clearWorkspaceForImport(state.projectRoot);
          }
          for (const target of targets) {
            await fs.mkdir(path.dirname(target.absPath), { recursive: true });
            await fs.writeFile(target.absPath, target.data);
          }
          state.lastSynctex = null;
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          const exportable = await listExportableFiles(state.projectRoot);
          const assets = exportable.filter((rel) => FIGURE_ASSET_EXTS.has(path.extname(rel).toLowerCase()));
          sendJson(res, 200, { ok: true, imported: targets.length, files, entryFile, assets });
          return;
        }

        if (method === "POST" && pathname === "/api/compile") {
          checkSlidingRateLimit(heavyRequestTimestamps, heavyRateLimitPerMin);
          const body = await readJsonBody(req);
          const requestedEngine = (body.engine ? String(body.engine) : "auto") as RequestedEngine;
          if (requestedEngine !== "auto" && !(LATEX_ENGINES as readonly string[]).includes(requestedEngine)) {
            sendJson(res, 400, { error: `Unsupported LaTeX engine: ${requestedEngine}` });
            return;
          }
          const files = await listProjectFiles(state.projectRoot);
          const defaultEntry = (await detectMainTex(state.projectRoot, files)) || "main.tex";
          const entry = String(body.entry || defaultEntry);

          state.activeCompile?.abort();
          const ac = new AbortController();
          state.activeCompile = ac;
          const onClose = () => {
            if (!res.writableEnded) ac.abort();
          };
          res.on("close", onClose);

          let result;
          try {
            result = await compileLatexProject({
              projectRoot: state.projectRoot,
              entryFile: entry,
              engine: requestedEngine,
              tectonicBin,
              tectonicPrefixArgs,
              timeoutMs: options.compileTimeoutMs,
              signal: ac.signal,
            });
          } finally {
            res.off("close", onClose);
            if (state.activeCompile === ac) state.activeCompile = null;
          }

          if (result.aborted || res.writableEnded) {
            if (!res.writableEnded) {
              sendJson(res, 499, { ok: false, aborted: true, diagnostics: [] });
            }
            return;
          }

          if (result.ok && result.pdf) {
            state.lastSynctex = result.synctex || null;
            const synctexAvail = state.lastSynctex ? "1" : "0";
            if (body.format === "json") {
              sendJson(res, 200, {
                ok: true,
                engine: result.engine,
                durationMs: result.durationMs,
                synctexAvailable: Boolean(state.lastSynctex),
                diagnostics: result.diagnostics,
                log: result.log,
                pdfBase64: result.pdf.toString("base64"),
              });
              return;
            }
            const encodedDiags = Buffer.from(JSON.stringify(result.diagnostics), "utf8").toString("base64");
            res.writeHead(200, {
              "Content-Type": "application/pdf",
              "Content-Length": String(result.pdf.length),
              "X-Compile-Duration-Ms": String(result.durationMs),
              ...(result.engine ? { "X-PaperForge-Engine": result.engine } : {}),
              "X-SyncTeX-Available": synctexAvail,
              ...(encodedDiags.length <= 8192 ? { "X-Compile-Diagnostics": encodedDiags } : {}),
              "Cache-Control": "no-store",
            });
            res.end(result.pdf);
            return;
          }

          const status = result.missingBinary ? 503 : 422;
          sendJson(res, status, {
            ok: false,
            missingBinary: result.missingBinary || null,
            durationMs: result.durationMs,
            diagnostics: result.diagnostics,
            log: result.log,
          });
          return;
        }

        if (method === "GET" && pathname === "/api/templates") {
          sendJson(res, 200, { templates: TEMPLATE_CATALOG });
          return;
        }

        if (method === "POST" && pathname === "/api/synctex/reverse") {
          const body = await readJsonBody(req);
          const page = Number(body.page || 1);
          const xPt = Number(body.xPt ?? 0);
          const yPt = Number(body.yPt ?? 0);
          if (!Number.isFinite(page) || !Number.isFinite(xPt) || !Number.isFinite(yPt)) {
            sendJson(res, 400, { error: "Invalid SyncTeX reverse query coordinates." });
            return;
          }
          sendJson(res, 200, reverseSyncLookup(state.lastSynctex, page, xPt, yPt));
          return;
        }

        if (method === "POST" && pathname === "/api/synctex/forward") {
          const body = await readJsonBody(req);
          const file = String(body.file || "");
          const line = Math.max(1, Number(body.line || 1));
          if (!file) {
            sendJson(res, 400, { error: "Provide 'file' and 'line' for SyncTeX forward lookup." });
            return;
          }
          sendJson(res, 200, forwardSyncLookup(state.lastSynctex, file, line));
          return;
        }

        if (method === "POST" && pathname === "/api/templates/apply") {
          if (!templatesDir) {
            sendJson(res, 500, { error: "Templates directory is not configured." });
            return;
          }
          const body = await readJsonBody(req);
          const templateId = String(body.templateId || "").trim();
          const overwrite = Boolean(body.overwrite);
          const outcome = await applyStarterTemplate({
            templatesDir,
            projectRoot: state.projectRoot,
            templateId,
            overwrite,
          });
          state.lastSynctex = null;
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          const exportable = await listExportableFiles(state.projectRoot);
          const assets = exportable.filter((rel) => FIGURE_ASSET_EXTS.has(path.extname(rel).toLowerCase()));
          sendJson(res, 200, { ok: true, ...outcome, files, entryFile, assets });
          return;
        }

        if (method === "POST" && pathname === "/api/import-docx") {
          const rawDocx = await readRawBody(req, MAX_ZIP_BYTES);
          const files = await listProjectFiles(state.projectRoot);
          const texFiles = await Promise.all(
            files
              .filter((f) => f.toLowerCase().endsWith(".tex"))
              .map(async (rel) => ({
                path: rel,
                content: await fs.readFile(await safeResolveInside(state.projectRoot, rel), "utf8"),
              }))
          );
          const analysis = analyzeDocxBuffer(rawDocx, texFiles);
          sendJson(res, 200, { ok: true, ...analysis });
          return;
        }

        if (method === "POST" && pathname === "/api/export-docx") {
          checkSlidingRateLimit(heavyRequestTimestamps, heavyRateLimitPerMin);
          const body = await readJsonBody(req);
          const files = await listProjectFiles(state.projectRoot);
          const defaultEntry = (await detectMainTex(state.projectRoot, files)) || "main.tex";
          const entry = String(body.entry || defaultEntry);

          const result = await exportDocxProject({
            projectRoot: state.projectRoot,
            entryFile: entry,
            pandocBin,
            pandocPrefixArgs,
            referenceDocxPath: templatesDir ? path.join(templatesDir, "reference.docx") : undefined,
          });

          if (result.ok && result.docx) {
            const filename = result.filename || "paper.docx";
            res.writeHead(200, {
              "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "Content-Length": String(result.docx.length),
              "Content-Disposition": `attachment; filename="${filename}"`,
              "X-Export-Duration-Ms": String(result.durationMs),
              "Cache-Control": "no-store",
            });
            res.end(result.docx);
            return;
          }

          const status = result.missingBinary ? 503 : 422;
          sendJson(res, status, {
            ok: false,
            missingBinary: result.missingBinary || null,
            durationMs: result.durationMs,
            error: result.log || "DOCX conversion failed.",
          });
          return;
        }

        if (method === "GET" && pathname === "/api/git/status") {
          sendJson(res, 200, await getGitStatus(state.projectRoot));
          return;
        }

        if (method === "POST" && pathname === "/api/git/init") {
          const initialized = await ensureProjectGitRepo(state.projectRoot);
          if (!initialized) {
            sendJson(res, 503, { error: "Git binary is not installed on PATH." });
            return;
          }
          sendJson(res, 200, { ok: true, status: await getGitStatus(state.projectRoot) });
          return;
        }

        if (method === "POST" && pathname === "/api/git/commit") {
          const body = await readJsonBody(req);
          const message = String(body.message || "");
          const committed = await commitProjectChanges(state.projectRoot, message);
          const status = await getGitStatus(state.projectRoot);
          sendJson(res, 200, { ok: true, ...committed, status });
          return;
        }

        if (method === "GET" && pathname === "/api/git/diff") {
          const hash = reqUrl.searchParams.get("hash") || "";
          const diff = await getCommitDiff(state.projectRoot, hash);
          sendJson(res, 200, { hash, diff });
          return;
        }

        if (method === "POST" && pathname === "/api/git/restore") {
          const body = await readJsonBody(req);
          const hash = String(body.hash || "");
          await restoreCommitVersion(state.projectRoot, hash);
          state.lastSynctex = null;
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          const status = await getGitStatus(state.projectRoot);
          sendJson(res, 200, { ok: true, hash, files, entryFile, status });
          return;
        }

        if (method === "POST" && pathname === "/api/git/remote") {
          const body = await readJsonBody(req);
          await configureGitRemote(state.projectRoot, String(body.url || ""));
          sendJson(res, 200, { ok: true, status: await getGitStatus(state.projectRoot) });
          return;
        }

        if (method === "POST" && pathname === "/api/git/pull") {
          const outcome = await pullAndMergeRemote(state.projectRoot);
          state.lastSynctex = null;
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          const status = await getGitStatus(state.projectRoot);
          sendJson(res, outcome.ok ? 200 : 409, { ...outcome, files, entryFile, status });
          return;
        }

        if (method === "POST" && pathname === "/api/git/push") {
          const outcome = await pushGitBranch(state.projectRoot);
          const status = await getGitStatus(state.projectRoot);
          sendJson(res, 200, { ...outcome, status });
          return;
        }

        if (method === "GET" && pathname === "/api/git/conflicts") {
          const relPath = reqUrl.searchParams.get("path") || "";
          const details = await getConflictedFileDetails(state.projectRoot, relPath);
          sendJson(res, 200, details);
          return;
        }

        if (method === "POST" && pathname === "/api/git/resolve-conflict") {
          const body = await readJsonBody(req);
          const relPath = String(body.path || "");
          const choices = Array.isArray(body.choices) ? (body.choices as ConflictChoice[]) : undefined;
          const resolvedContent = typeof body.resolvedContent === "string" ? body.resolvedContent : undefined;
          const status = await resolveConflictedFile(state.projectRoot, relPath, { choices, resolvedContent });
          const files = await listProjectFiles(state.projectRoot);
          const entryFile = await detectMainTex(state.projectRoot, files);
          sendJson(res, 200, { ok: true, files, entryFile, status });
          return;
        }

        if (method === "GET" && pathname === "/api/comments") {
          sendJson(res, 200, { comments: await loadProjectComments(state.projectRoot) });
          return;
        }

        if (method === "GET" && pathname === "/api/citations/resolve") {
          const query = (reqUrl.searchParams.get("q") || "").trim();
          if (!query) {
            sendJson(res, 400, { error: "Query parameter 'q' is required." });
            return;
          }
          const results = await resolveCitationQuery(query);
          sendJson(res, 200, { ok: true, results });
          return;
        }

        if (method === "POST" && pathname === "/api/citations/add") {
          const body = await readJsonBody(req);
          const key = String(body.key || "").trim();
          const bibtex = String(body.bibtex || "").trim();
          if (!key || !bibtex) {
            sendJson(res, 400, { error: "Both 'key' and 'bibtex' are required." });
            return;
          }
          const currentFiles = await listProjectFiles(state.projectRoot);
          const defaultBib = currentFiles.find((f) => f.toLowerCase().endsWith(".bib")) || "references.bib";
          const bibFile = String(body.bibFile || defaultBib).trim();
          const outcome = await appendBibEntry({
            projectRoot: state.projectRoot,
            bibFile,
            key,
            bibtex,
          });
          const files = await listProjectFiles(state.projectRoot);
          sendJson(res, 200, { ok: true, ...outcome, files });
          return;
        }

        if (method === "POST" && pathname === "/api/comments") {
          const body = await readJsonBody(req);
          const outcome = await addProjectComment(state.projectRoot, {
            file: String(body.file || ""),
            line: Number(body.line || 1),
            author: String(body.author || "Coauthor"),
            body: String(body.body || ""),
          });
          sendJson(res, 200, { ok: true, ...outcome });
          return;
        }

        if (method === "POST" && pathname === "/api/comments/reply") {
          const body = await readJsonBody(req);
          const comments = await replyToProjectComment(state.projectRoot, String(body.id || ""), {
            author: String(body.author || "Coauthor"),
            body: String(body.body || ""),
          });
          sendJson(res, 200, { ok: true, comments });
          return;
        }

        if (method === "POST" && pathname === "/api/comments/resolve") {
          const body = await readJsonBody(req);
          const comments = await setProjectCommentResolved(
            state.projectRoot,
            String(body.id || ""),
            Boolean(body.resolved)
          );
          sendJson(res, 200, { ok: true, comments });
          return;
        }

        if (method === "DELETE" && pathname === "/api/comments") {
          const id = reqUrl.searchParams.get("id") || "";
          const comments = await deleteProjectComment(state.projectRoot, id);
          sendJson(res, 200, { ok: true, comments });
          return;
        }

        // Strictly loopback keyless bridge for local Ollama when browser CORS blocks 127.0.0.1:11434
        if (method === "POST" && (pathname === "/api/ai/ollama/tags" || pathname === "/api/ai/ollama/chat")) {
          const body = await readJsonBody(req);
          if ("apiKey" in body || "authorization" in body || "x-api-key" in body) {
            throw new BadRequestError("Cloud API keys must stay in browser storage and never be sent to the server.");
          }
          const rawBase = typeof body.baseUrl === "string" && body.baseUrl.trim()
            ? body.baseUrl.trim()
            : "http://127.0.0.1:11434";
          let parsedBase: URL;
          try {
            parsedBase = new URL(rawBase);
          } catch {
            throw new BadRequestError("Invalid local Ollama URL.");
          }
          if ((parsedBase.protocol !== "http:" && parsedBase.protocol !== "https:") || parsedBase.username || parsedBase.password) {
            throw new BadRequestError("Ollama bridge only accepts http(s) loopback URLs without credentials.");
          }
          const host = parsedBase.hostname.toLowerCase();
          if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
            throw new BadRequestError("Ollama bridge only connects to local loopback (127.0.0.1 or localhost).");
          }
          const cleanBase = `${parsedBase.protocol}//${parsedBase.host}`;

          if (pathname === "/api/ai/ollama/tags") {
            let upstream: Response;
            try {
              upstream = await fetch(`${cleanBase}/api/tags`, { signal: AbortSignal.timeout(10_000) });
            } catch (err) {
              sendJson(res, 502, {
                error: `Cannot reach local Ollama at ${cleanBase}: ${err instanceof Error ? err.message : String(err)}`,
              });
              return;
            }
            const payload = (await upstream.json().catch(() => ({}))) as { models?: Array<{ name?: string }> };
            if (!upstream.ok) {
              sendJson(res, upstream.status, payload);
              return;
            }
            const models = (payload.models ?? [])
              .map((m) => (typeof m.name === "string" ? m.name.trim() : ""))
              .filter(Boolean);
            sendJson(res, 200, { models });
            return;
          }

          const model = typeof body.model === "string" ? body.model.trim() : "";
          const messages = Array.isArray(body.messages) ? body.messages : [];
          if (!model || messages.length === 0) {
            throw new BadRequestError("model and messages are required.");
          }
          let upstream: Response;
          try {
            upstream = await fetch(`${cleanBase}/api/chat`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ model, stream: false, messages }),
              signal: AbortSignal.timeout(60_000),
            });
          } catch (err) {
            sendJson(res, 502, {
              error: `Cannot reach local Ollama at ${cleanBase}: ${err instanceof Error ? err.message : String(err)}`,
            });
            return;
          }
          const payload = await upstream.json().catch(() => ({ error: "Invalid JSON from local Ollama" }));
          sendJson(res, upstream.status, payload);
          return;
        }

        sendJson(res, 404, { error: `Unknown API route: ${pathname}` });
        return;
      }

      // Optional static build serving for production/Docker bundle
      if (options.staticDir && method === "GET") {
        const target = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const absStatic = await safeResolveInside(options.staticDir, target);
        const content = await fs.readFile(absStatic);
        const ext = path.extname(absStatic).toLowerCase();
        res.writeHead(200, {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
          "Content-Length": String(content.length),
          "Cache-Control": "no-store",
        });
        res.end(content);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (
        err instanceof PathSecurityError ||
        err instanceof BadRequestError ||
        err instanceof BodyLimitError ||
        err instanceof RateLimitError ||
        err instanceof ZipFormatError ||
        err instanceof GitInputError ||
        err instanceof CommentInputError
      ) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        sendJson(res, 404, { error: "Requested file or directory not found." });
        return;
      }
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { error: "Malformed JSON request body." });
        return;
      }
      sendJson(res, 500, { error: err instanceof Error ? err.message : "Internal server error" });
    }
  });
}
