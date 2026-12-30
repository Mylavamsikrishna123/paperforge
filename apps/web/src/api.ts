export type LatexEngine = "tectonic" | "pdflatex" | "xelatex" | "lualatex";
export type RequestedEngine = LatexEngine | "auto";

export interface BinaryStatus {
  available: boolean;
  version: string | null;
}

export interface HealthResponse {
  ok: boolean;
  projectRoot: string;
  tectonic: BinaryStatus;
  pandoc: BinaryStatus;
  engines?: Record<LatexEngine, BinaryStatus>;
}

export interface CompileDiagnostic {
  file: string;
  line: number | null;
  column: number;
  severity: "error" | "warning" | "info";
  message: string;
  raw?: string;
}

export type CompileOutcome =
  | {
      ok: true;
      engine?: LatexEngine;
      pdfBlob: Blob;
      durationMs: number;
      synctexAvailable: boolean;
      diagnostics: CompileDiagnostic[];
      log: string;
    }
  | {
      ok: false;
      aborted?: boolean;
      missingBinary: string | null;
      durationMs: number;
      diagnostics: CompileDiagnostic[];
      log: string;
    };

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return res.json();
}

export async function listFiles(): Promise<{
  projectRoot: string;
  files: string[];
  entryFile: string | null;
  assets?: string[];
}> {
  const res = await fetch("/api/project/files");
  if (!res.ok) throw new Error(`Failed to list files (${res.status})`);
  return res.json();
}

export async function readFile(relPath: string): Promise<{ path: string; content: string }> {
  const res = await fetch(`/api/project/file?path=${encodeURIComponent(relPath)}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to read ${relPath}`);
  }
  return res.json();
}

export async function saveFile(
  relPath: string,
  content: string
): Promise<{ files: string[]; entryFile: string | null }> {
  const res = await fetch("/api/project/file", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: relPath, content }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to save ${relPath}`);
  }
  return res.json();
}

export async function renameProjectFile(
  oldPath: string,
  newPath: string
): Promise<{ files: string[]; entryFile: string | null }> {
  const res = await fetch("/api/project/file/rename", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ oldPath, newPath }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to rename ${oldPath}`);
  return data;
}

export async function deleteProjectFile(
  relPath: string
): Promise<{ files: string[]; entryFile: string | null }> {
  const res = await fetch(`/api/project/file?path=${encodeURIComponent(relPath)}`, {
    method: "DELETE",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to delete ${relPath}`);
  return data;
}

export async function openProjectFolder(
  dirPath: string
): Promise<{ projectRoot: string; files: string[]; entryFile: string | null; assets?: string[] }> {
  const res = await fetch("/api/project/open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: dirPath }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to open folder ${dirPath}`);
  }
  return res.json();
}

export async function compileProject(
  entry: string,
  signal?: AbortSignal,
  engine: RequestedEngine = "auto"
): Promise<CompileOutcome> {
  let res: Response;
  try {
    res = await fetch("/api/compile", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({ entry, engine, format: "json" }),
    });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") {
      return { ok: false, aborted: true, missingBinary: null, durationMs: 0, diagnostics: [], log: "" };
    }
    throw err;
  }

  if (res.ok) {
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const payload = (await res.json()) as {
        engine?: LatexEngine;
        pdfBase64: string;
        durationMs: number;
        synctexAvailable: boolean;
        diagnostics?: CompileDiagnostic[];
        log?: string;
      };
      const binary = atob(payload.pdfBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return {
        ok: true,
        engine: payload.engine,
        pdfBlob: new Blob([bytes], { type: "application/pdf" }),
        durationMs: Number(payload.durationMs || 0),
        synctexAvailable: Boolean(payload.synctexAvailable),
        diagnostics: Array.isArray(payload.diagnostics) ? payload.diagnostics : [],
        log: String(payload.log || ""),
      };
    }
    const pdfBlob = await res.blob();
    const durationMs = Number(res.headers.get("X-Compile-Duration-Ms") || 0);
    const synctexAvailable = res.headers.get("X-SyncTeX-Available") === "1";
    return { ok: true, pdfBlob, durationMs, synctexAvailable, diagnostics: [], log: "" };
  }

  const data = await res.json().catch(() => ({}));
  return {
    ok: false,
    missingBinary: data.missingBinary || null,
    durationMs: Number(data.durationMs || 0),
    diagnostics: Array.isArray(data.diagnostics) ? data.diagnostics : [],
    log: String(data.log || data.error || "Compilation failed"),
  };
}

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
}

export async function fetchTemplates(): Promise<TemplateInfo[]> {
  const res = await fetch("/api/templates");
  if (!res.ok) throw new Error(`Failed to load templates (${res.status})`);
  const data = await res.json();
  return Array.isArray(data.templates) ? data.templates : [];
}

export async function applyTemplate(
  templateId: string,
  overwrite: boolean
): Promise<{ written: string[]; skipped: string[]; files: string[]; entryFile: string | null; assets?: string[] }> {
  const res = await fetch("/api/templates/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ templateId, overwrite }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to apply template ${templateId}`);
  return data;
}

export type DocxOutcome =
  | { ok: true; blob: Blob; filename: string; durationMs: number }
  | { ok: false; missingBinary: string | null; error: string };

export async function exportDocx(entry: string): Promise<DocxOutcome> {
  const res = await fetch("/api/export-docx", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entry }),
  });
  if (res.ok) {
    const blob = await res.blob();
    const disp = res.headers.get("Content-Disposition") || "";
    const fnMatch = /filename="([^"]+)"/.exec(disp);
    return {
      ok: true,
      blob,
      filename: fnMatch?.[1] || "paper.docx",
      durationMs: Number(res.headers.get("X-Export-Duration-Ms") || 0),
    };
  }
  const data = await res.json().catch(() => ({}));
  return {
    ok: false,
    missingBinary: data.missingBinary || null,
    error: String(data.error || "DOCX export failed"),
  };
}

export async function importProjectZip(
  file: Blob
): Promise<{ imported: number; files: string[]; entryFile: string | null; assets?: string[] }> {
  const res = await fetch("/api/project/import-zip", {
    method: "POST",
    headers: { "Content-Type": "application/zip" },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to import zip (${res.status})`);
  return data;
}

export async function exportProjectZip(): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch("/api/project/export-zip");
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Failed to export zip (${res.status})`);
  }
  const blob = await res.blob();
  const disp = res.headers.get("Content-Disposition") || "";
  const fnMatch = /filename="([^"]+)"/.exec(disp);
  return { blob, filename: fnMatch?.[1] || "paperforge-project.zip" };
}

export type ReverseSyncResponse =
  | { found: true; file: string; line: number; column: number }
  | { found: false };

export type ForwardSyncResponse =
  | { found: true; page: number; file: string; line: number; xPt: number; yPt: number; widthPt: number; heightPt: number }
  | { found: false };

export async function reverseSynctex(page: number, xPt: number, yPt: number): Promise<ReverseSyncResponse> {
  const res = await fetch("/api/synctex/reverse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page, xPt, yPt }),
  });
  if (!res.ok) throw new Error(`SyncTeX reverse lookup failed (${res.status})`);
  return res.json();
}

export async function forwardSynctex(file: string, line: number): Promise<ForwardSyncResponse> {
  const res = await fetch("/api/synctex/forward", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file, line }),
  });
  if (!res.ok) throw new Error(`SyncTeX forward lookup failed (${res.status})`);
  return res.json();
}

export interface GitChangedFile {
  path: string;
  status: string;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  date: string;
}

export interface GitStatusReport {
  available: boolean;
  isRepo: boolean;
  branch: string | null;
  remoteUrl: string | null;
  ahead: number;
  behind: number;
  conflictedFiles: string[];
  changedFiles: GitChangedFile[];
  commits: GitCommitInfo[];
}

export interface ConflictBlock {
  index: number;
  oursLabel: string;
  theirsLabel: string;
  ours: string;
  theirs: string;
}

export type ConflictChoice = "ours" | "theirs" | "both";

export interface CommentReply {
  id: string;
  author: string;
  body: string;
  createdAt: string;
}

export interface ProjectComment {
  id: string;
  file: string;
  line: number;
  author: string;
  body: string;
  createdAt: string;
  resolved: boolean;
  replies: CommentReply[];
}

export async function fetchGitStatus(): Promise<GitStatusReport> {
  const res = await fetch("/api/git/status");
  if (!res.ok) throw new Error(`Failed to fetch Git status (${res.status})`);
  return res.json();
}

export async function initGitRepo(): Promise<{ ok: boolean; status: GitStatusReport }> {
  const res = await fetch("/api/git/init", { method: "POST" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to initialize Git repository");
  return data;
}

export async function commitGitChanges(
  message: string
): Promise<{ ok: boolean; committed: boolean; hash?: string; message: string; reason?: string; status: GitStatusReport }> {
  const res = await fetch("/api/git/commit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Git commit failed");
  return data;
}

export async function fetchGitDiff(hash: string): Promise<{ hash: string; diff: string }> {
  const res = await fetch(`/api/git/diff?hash=${encodeURIComponent(hash)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to load commit diff");
  return data;
}

export async function restoreGitCommit(
  hash: string
): Promise<{ ok: boolean; hash: string; files: string[]; entryFile: string | null; status: GitStatusReport }> {
  const res = await fetch("/api/git/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ hash }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to restore commit");
  return data;
}

export async function fetchOllamaTagsBridge(baseUrl: string): Promise<string[]> {
  const res = await fetch("/api/ai/ollama/tags", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseUrl }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Ollama tags failed (${res.status})`);
  return Array.isArray(data.models) ? data.models : [];
}

export async function chatOllamaBridge(args: {
  baseUrl: string;
  model: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  signal?: AbortSignal;
}): Promise<unknown> {
  const res = await fetch("/api/ai/ollama/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      baseUrl: args.baseUrl,
      model: args.model,
      messages: args.messages,
    }),
    signal: args.signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || data.error || `Ollama bridge failed (${res.status})`);
  return data;
}

export async function uploadProjectAsset(
  relPath: string,
  bytes: ArrayBuffer | Uint8Array
): Promise<{ ok: boolean; path: string; assets: string[] }> {
  const res = await fetch(`/api/project/asset?path=${encodeURIComponent(relPath)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to upload asset (${res.status})`);
  return data;
}

export function getProjectAssetUrl(relPath: string): string {
  return `/api/project/asset?path=${encodeURIComponent(relPath)}`;
}

export async function configureGitRemoteApi(url: string): Promise<{ ok: boolean; status: GitStatusReport }> {
  const res = await fetch("/api/git/remote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to save Git remote");
  return data;
}

export async function pullGitRemoteApi(): Promise<{
  ok: boolean;
  conflicts: string[];
  summary: string;
  files: string[];
  entryFile: string | null;
  status: GitStatusReport;
}> {
  const res = await fetch("/api/git/pull", { method: "POST" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) throw new Error(data.error || "Git pull failed");
  return data;
}

export async function pushGitRemoteApi(): Promise<{
  ok: boolean;
  branch: string;
  summary: string;
  status: GitStatusReport;
}> {
  const res = await fetch("/api/git/push", { method: "POST" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Git push failed");
  return data;
}

export async function fetchGitConflictsApi(
  relPath: string
): Promise<{ path: string; content: string; blocks: ConflictBlock[] }> {
  const res = await fetch(`/api/git/conflicts?path=${encodeURIComponent(relPath)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to read conflict blocks");
  return data;
}

export async function resolveGitConflictApi(payload: {
  path: string;
  choices?: ConflictChoice[];
  resolvedContent?: string;
}): Promise<{ ok: boolean; files: string[]; entryFile: string | null; status: GitStatusReport }> {
  const res = await fetch("/api/git/resolve-conflict", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to resolve conflict");
  return data;
}

export async function fetchCommentsApi(): Promise<ProjectComment[]> {
  const res = await fetch("/api/comments");
  if (!res.ok) throw new Error("Failed to load project comments");
  const data = (await res.json()) as { comments?: ProjectComment[] };
  return data.comments ?? [];
}

export async function addCommentApi(input: {
  file: string;
  line: number;
  author: string;
  body: string;
}): Promise<ProjectComment[]> {
  const res = await fetch("/api/comments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to add comment");
  return data.comments ?? [];
}

export async function replyCommentApi(
  id: string,
  input: { author: string; body: string }
): Promise<ProjectComment[]> {
  const res = await fetch("/api/comments/reply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...input }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to add reply");
  return data.comments ?? [];
}

export async function resolveCommentApi(id: string, resolved: boolean): Promise<ProjectComment[]> {
  const res = await fetch("/api/comments/resolve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, resolved }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to update comment");
  return data.comments ?? [];
}

export interface CitationCandidate {
  key: string;
  title: string;
  authors: string;
  year: string;
  venue: string;
  doi?: string;
  arxivId?: string;
  source: "zotero" | "doi" | "arxiv" | "crossref";
  bibtex: string;
}

export async function resolveCitationsApi(query: string): Promise<CitationCandidate[]> {
  const res = await fetch(`/api/citations/resolve?q=${encodeURIComponent(query)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Citation lookup failed");
  return Array.isArray(data.results) ? data.results : [];
}

export async function addCitationApi(input: {
  key: string;
  bibtex: string;
  bibFile?: string;
}): Promise<{ ok: boolean; added: boolean; duplicate: boolean; key: string; bibFile: string; files: string[] }> {
  const res = await fetch("/api/citations/add", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to add citation");
  return data;
}

export interface DocxMatchedHunk {
  id: string;
  file: string;
  line: number;
  kind: "insert" | "delete" | "replace";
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
  kind: "insert" | "delete" | "replace";
  author: string;
  date: string;
  oldText: string;
  newText: string;
  context: string;
  reason: string;
}

export interface DocxComment {
  id: string;
  author: string;
  date: string;
  text: string;
  anchorText: string;
}

export interface DocxImportAnalysis {
  matched: DocxMatchedHunk[];
  unmatched: DocxUnmatchedChange[];
  comments: DocxComment[];
}

export async function importDocxDiffApi(file: Blob): Promise<DocxImportAnalysis> {
  const res = await fetch("/api/import-docx", {
    method: "POST",
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Failed to import .docx (${res.status})`);
  return {
    matched: Array.isArray(data.matched) ? data.matched : [],
    unmatched: Array.isArray(data.unmatched) ? data.unmatched : [],
    comments: Array.isArray(data.comments) ? data.comments : [],
  };
}

export async function deleteCommentApi(id: string): Promise<ProjectComment[]> {
  const res = await fetch(`/api/comments?id=${encodeURIComponent(id)}`, { method: "DELETE" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Failed to delete comment");
  return data.comments ?? [];
}
