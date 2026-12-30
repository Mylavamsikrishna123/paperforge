import { useRef, useState } from "react";
import {
  importDocxDiffApi,
  readFile,
  saveFile,
  type DocxImportAnalysis,
  type DocxMatchedHunk,
} from "../api";

interface DocxImportModalProps {
  open: boolean;
  onClose: () => void;
  onApplied: (updatedFiles: string[], count: number) => void;
}

function applyHunksToString(source: string, hunks: DocxMatchedHunk[]): string {
  const sorted = [...hunks].sort((a, b) => b.startOffset - a.startOffset);
  let next = source;
  for (const h of sorted) {
    if (next.slice(h.startOffset, h.endOffset) !== h.oldText) {
      throw new Error(`Cannot apply hunk at ${h.file}:${h.line} because source text changed.`);
    }
    next = `${next.slice(0, h.startOffset)}${h.newText}${next.slice(h.endOffset)}`;
  }
  return next;
}

export function DocxImportModal({ open, onClose, onApplied }: DocxImportModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<DocxImportAnalysis | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  if (!open) return null;

  async function handleFilePicked(file: File | null) {
    if (!file) return;
    setLoading(true);
    setError(null);
    try {
      const res = await importDocxDiffApi(file);
      setAnalysis(res);
      setSelectedIds(new Set(res.matched.map((m) => m.id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to parse .docx Track Changes.");
    } finally {
      setLoading(false);
    }
  }

  function toggleId(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleApplySelected() {
    if (!analysis) return;
    const chosen = analysis.matched.filter((h) => selectedIds.has(h.id));
    if (chosen.length === 0) return;

    setApplying(true);
    setError(null);
    try {
      const byFile = new Map<string, DocxMatchedHunk[]>();
      for (const h of chosen) {
        const list = byFile.get(h.file) || [];
        list.push(h);
        byFile.set(h.file, list);
      }
      const updatedFiles: string[] = [];
      for (const [relPath, hunks] of byFile.entries()) {
        const current = await readFile(relPath);
        const patched = applyHunksToString(current.content, hunks);
        await saveFile(relPath, patched);
        updatedFiles.push(relPath);
      }
      onApplied(updatedFiles, chosen.length);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply selected Track Changes.");
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Import Word Track Changes">
      <div className="modal-card" style={{ width: "min(720px, 92vw)" }}>
        <h3>Import Word Track Changes (.docx → .tex)</h3>
        <p className="muted">
          Upload a reviewed <code>.docx</code> file. PaperForge aligns Word Track Changes (<code>w:ins</code>/<code>w:del</code>) to your LaTeX source without touching macros or citations.
        </p>

        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: "none" }}
            onChange={(e) => {
              void handleFilePicked(e.target.files?.[0] || null);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={loading}
            onClick={() => fileInputRef.current?.click()}
          >
            {loading ? "Analyzing .docx…" : "Choose .docx file"}
          </button>
          {analysis && (
            <span className="muted" style={{ fontSize: 12 }}>
              {analysis.matched.length} matched · {analysis.unmatched.length} unmatched · {analysis.comments.length} comments
            </span>
          )}
        </div>

        {error && (
          <p className="pill pill-err" style={{ marginTop: 10 }}>
            {error}
          </p>
        )}

        {analysis && (
          <div style={{ maxHeight: 360, overflowY: "auto", marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
            {analysis.matched.map((h) => (
              <label
                key={h.id}
                style={{
                  display: "block",
                  border: "1px solid var(--border)",
                  borderRadius: 8,
                  padding: 10,
                  background: "var(--muted-bg)",
                  cursor: "pointer",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(h.id)}
                    onChange={() => toggleId(h.id)}
                  />
                  <strong>{h.file}:{h.line}</strong>
                  <span className="muted">({h.kind} by {h.author})</span>
                </div>
                {h.oldText && (
                  <div style={{ fontSize: 12, color: "var(--err-fg)", marginTop: 6 }}>
                    − {h.oldText}
                  </div>
                )}
                {h.newText && (
                  <div style={{ fontSize: 12, color: "var(--ok-fg)", marginTop: 4 }}>
                    + {h.newText}
                  </div>
                )}
              </label>
            ))}

            {analysis.unmatched.length > 0 && (
              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                <strong style={{ fontSize: 12 }}>Unmatched Edits (review manually)</strong>
                {analysis.unmatched.map((u) => (
                  <div key={u.id} style={{ fontSize: 12, marginTop: 6, opacity: 0.85 }}>
                    [{u.kind}] {u.author}: <code>{u.oldText || u.newText}</code> — <span className="muted">{u.reason}</span>
                  </div>
                ))}
              </div>
            )}

            {analysis.comments.length > 0 && (
              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                <strong style={{ fontSize: 12 }}>Word Comments</strong>
                {analysis.comments.map((c) => (
                  <div key={c.id} style={{ fontSize: 12, marginTop: 6 }}>
                    <strong>{c.author}</strong>{c.anchorText ? ` on "${c.anchorText}"` : ""}: {c.text}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
          {analysis && analysis.matched.length > 0 && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={applying || selectedIds.size === 0}
              onClick={() => void handleApplySelected()}
            >
              {applying ? "Applying…" : `Apply ${selectedIds.size} selected`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
