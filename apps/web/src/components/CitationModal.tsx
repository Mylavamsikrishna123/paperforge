import { useState } from "react";
import { addCitationApi, resolveCitationsApi, type CitationCandidate } from "../api";

interface CitationModalProps {
  open: boolean;
  bibFiles: string[];
  onClose: () => void;
  onAdded: (result: { key: string; bibFile: string; files: string[]; duplicate: boolean }) => void;
}

export function CitationModal({ open, bibFiles, onClose, onAdded }: CitationModalProps) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<CitationCandidate[]>([]);
  const [targetBib, setTargetBib] = useState(bibFiles[0] || "references.bib");
  const [addingKey, setAddingKey] = useState<string | null>(null);

  if (!open) return null;

  const activeBibFile = bibFiles.includes(targetBib) ? targetBib : bibFiles[0] || "references.bib";

  async function handleSearch(e?: React.FormEvent) {
    e?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const items = await resolveCitationsApi(query.trim());
      setResults(items);
      if (items.length === 0) {
        setError("No matching citations found via Zotero, DOI, arXiv, or Crossref.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Citation lookup failed.");
    } finally {
      setLoading(false);
    }
  }

  async function handleAdd(item: CitationCandidate) {
    setAddingKey(item.key);
    setError(null);
    try {
      const res = await addCitationApi({
        key: item.key,
        bibtex: item.bibtex,
        bibFile: activeBibFile,
      });
      onAdded({ key: res.key, bibFile: res.bibFile, files: res.files, duplicate: res.duplicate });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add BibTeX entry.");
    } finally {
      setAddingKey(null);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Add citation from DOI, arXiv, or Zotero">
      <div className="modal-card" style={{ width: "min(680px, 92vw)" }}>
        <h3>Add Citation (Zotero / DOI / arXiv)</h3>
        <p className="muted">
          Paste a DOI (<code>10.1145/...</code>), arXiv ID/URL (<code>2301.07041</code>), or paper title. Also queries local Zotero Better BibTeX if running.
        </p>
        <form onSubmit={handleSearch} style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <input
            className="folder-input"
            placeholder="DOI, arXiv ID/URL, or title..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            style={{ flex: "1 1 200px", minWidth: 0 }}
          />
          <button type="submit" className="btn btn-primary" disabled={loading || !query.trim()}>
            {loading ? "Searching…" : "Lookup"}
          </button>
        </form>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
          <label className="muted" htmlFor="target-bib-select" style={{ fontSize: 12 }}>
            Target .bib file:
          </label>
          <select
            id="target-bib-select"
            className="folder-input"
            value={activeBibFile}
            onChange={(e) => setTargetBib(e.target.value)}
            style={{ maxWidth: 240, width: "auto" }}
          >
            {(bibFiles.length > 0 ? bibFiles : ["references.bib"]).map((bf) => (
              <option key={bf} value={bf}>
                {bf}
              </option>
            ))}
          </select>
        </div>
        {error && (
          <p className="pill pill-err" style={{ marginTop: 10 }}>
            {error}
          </p>
        )}
        <div style={{ maxHeight: 320, overflowY: "auto", marginTop: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          {results.map((item) => (
            <div
              key={`${item.source}-${item.key}-${item.doi || item.arxivId || item.title}`}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: 10,
                background: "var(--muted-bg)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{item.title}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {item.authors} {item.year ? `(${item.year})` : ""} · {item.venue} · <strong>{item.source.toUpperCase()}</strong>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={addingKey === item.key}
                  onClick={() => void handleAdd(item)}
                >
                  {addingKey === item.key ? "Adding…" : `Insert \\cite{${item.key}}`}
                </button>
              </div>
              <pre style={{ fontSize: 11, marginTop: 8, whiteSpace: "pre-wrap", opacity: 0.9 }}>{item.bibtex}</pre>
            </div>
          ))}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
