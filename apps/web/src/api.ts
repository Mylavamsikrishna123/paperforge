export interface BinaryStatus {
  available: boolean;
  version: string | null;
}

export interface HealthResponse {
  ok: boolean;
  projectRoot: string;
  tectonic: BinaryStatus;
  pandoc: BinaryStatus;
}

export interface CompileDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  message: string;
}

export type CompileOutcome =
  | { ok: true; pdfBlob: Blob; durationMs: number }
  | {
      ok: false;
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

export async function listFiles(): Promise<{ projectRoot: string; files: string[] }> {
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

export async function saveFile(relPath: string, content: string): Promise<{ files: string[] }> {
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

export async function openProjectFolder(dirPath: string): Promise<{ projectRoot: string; files: string[] }> {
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

export async function compileProject(entry: string): Promise<CompileOutcome> {
  const res = await fetch("/api/compile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entry }),
  });

  if (res.ok) {
    const pdfBlob = await res.blob();
    const durationMs = Number(res.headers.get("X-Compile-Duration-Ms") || 0);
    return { ok: true, pdfBlob, durationMs };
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
