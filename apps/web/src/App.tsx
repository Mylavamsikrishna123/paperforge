import { useCallback, useEffect, useState } from "react";
import {
  applyTemplate,
  compileProject,
  exportDocx,
  fetchHealth,
  fetchTemplates,
  listFiles,
  openProjectFolder,
  readFile,
  saveFile,
  type CompileDiagnostic,
  type HealthResponse,
  type TemplateInfo,
} from "./api";
import { LatexEditor } from "./components/LatexEditor";

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [projectRoot, setProjectRoot] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [activeFile, setActiveFile] = useState("main.tex");
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [statusMsg, setStatusMsg] = useState("Loading workspace...");
  const [diagnostics, setDiagnostics] = useState<CompileDiagnostic[]>([]);
  const [compileLog, setCompileLog] = useState("");
  const [missingBinary, setMissingBinary] = useState<string | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderInput, setFolderInput] = useState("");
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [overwriteTemplate, setOverwriteTemplate] = useState(true);
  const [exporting, setExporting] = useState(false);

  const dirty = content !== savedContent;

  const revokePdf = useCallback((nextUrl: string | null) => {
    setPdfUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  }, []);

  const loadFileIntoEditor = useCallback(async (relPath: string) => {
    const data = await readFile(relPath);
    setActiveFile(data.path);
    setContent(data.content);
    setSavedContent(data.content);
  }, []);

  const runCompile = useCallback(
    async (entryOverride?: string) => {
      const targetEntry =
        entryOverride ||
        (activeFile.endsWith(".tex") ? activeFile : files.find((f) => f === "main.tex") || files.find((f) => f.endsWith(".tex")) || "main.tex");

      setCompiling(true);
      setStatusMsg(`Compiling ${targetEntry}...`);
      try {
        const res = await compileProject(targetEntry);
        if (res.ok) {
          const url = URL.createObjectURL(res.pdfBlob);
          revokePdf(url);
          setDiagnostics([]);
          setCompileLog("");
          setMissingBinary(null);
          setStatusMsg(`Compiled ${targetEntry} in ${res.durationMs} ms`);
        } else {
          setDiagnostics(res.diagnostics);
          setCompileLog(res.log);
          setMissingBinary(res.missingBinary);
          setStatusMsg(
            res.missingBinary
              ? `Compiler missing: ${res.missingBinary}`
              : `Compile failed (${res.diagnostics.length} issue${res.diagnostics.length === 1 ? "" : "s"})`
          );
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : "Compile request failed");
      } finally {
        setCompiling(false);
      }
    },
    [activeFile, files, revokePdf]
  );

  const handleSaveAndCompile = useCallback(async () => {
    if (!activeFile) return;
    try {
      setStatusMsg(`Saving ${activeFile}...`);
      const saved = await saveFile(activeFile, content);
      setSavedContent(content);
      setFiles(saved.files);
      await runCompile();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Save failed");
    }
  }, [activeFile, content, runCompile]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [h, listing, tpls] = await Promise.all([fetchHealth(), listFiles(), fetchTemplates()]);
        if (!active) return;
        setHealth(h);
        setTemplates(tpls);
        setProjectRoot(listing.projectRoot);
        setFolderInput(listing.projectRoot);
        setFiles(listing.files);
        const first = listing.files.find((f) => f === "main.tex") || listing.files[0];
        if (first) {
          await loadFileIntoEditor(first);
        }
        setStatusMsg(
          h.tectonic.available
            ? "Ready — press Ctrl+S to save & compile"
            : "Ready (tectonic not on PATH; editing & saving work locally)"
        );
      } catch (err) {
        if (active) setStatusMsg(err instanceof Error ? err.message : "Failed to initialize");
      }
    })();
    return () => {
      active = false;
    };
  }, [loadFileIntoEditor]);

  const handleOpenFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await openProjectFolder(folderInput);
      setProjectRoot(res.projectRoot);
      setFiles(res.files);
      setFolderModalOpen(false);
      revokePdf(null);
      setDiagnostics([]);
      const first = res.files.find((f) => f === "main.tex") || res.files[0];
      if (first) {
        await loadFileIntoEditor(first);
      } else {
        setActiveFile("");
        setContent("");
        setSavedContent("");
      }
      setStatusMsg(`Opened ${res.projectRoot}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to open folder");
    }
  };

  const handleApplyTemplate = async (templateId: string) => {
    try {
      const res = await applyTemplate(templateId, overwriteTemplate);
      setFiles(res.files);
      setTemplateModalOpen(false);
      revokePdf(null);
      setDiagnostics([]);
      const first = res.files.find((f) => f === "main.tex") || res.files[0];
      if (first) {
        await loadFileIntoEditor(first);
      }
      setStatusMsg(`Applied template '${templateId}' (${res.written.length} written, ${res.skipped.length} kept)`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to apply template");
    }
  };

  const handleExportDocx = async () => {
    const targetEntry =
      (activeFile.endsWith(".tex") ? activeFile : files.find((f) => f === "main.tex") || files.find((f) => f.endsWith(".tex"))) ||
      "main.tex";
    setExporting(true);
    try {
      if (dirty && activeFile) {
        const saved = await saveFile(activeFile, content);
        setSavedContent(content);
        setFiles(saved.files);
      }
      setStatusMsg(`Exporting ${targetEntry} to Word (.docx)...`);
      const res = await exportDocx(targetEntry);
      if (res.ok) {
        const url = URL.createObjectURL(res.blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setMissingBinary(null);
        setStatusMsg(`Exported ${res.filename} in ${res.durationMs} ms`);
      } else {
        if (res.missingBinary) setMissingBinary(res.missingBinary);
        setStatusMsg(res.missingBinary ? `Missing binary: ${res.missingBinary}` : res.error);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "DOCX export failed");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <span className="brand-mark">P</span>
          <strong>PaperForge</strong>
          <span className="workspace-path" title={projectRoot}>
            {projectRoot || "No folder open"}
          </span>
        </div>

        <div className="toolbar-actions">
          <span className={`pill ${health?.tectonic.available ? "pill-ok" : "pill-warn"}`}>
            {health?.tectonic.available ? "Tectonic Ready" : "Tectonic Missing"}
          </span>
          <span className={`pill ${health?.pandoc.available ? "pill-ok" : "pill-warn"}`}>
            {health?.pandoc.available ? "Pandoc Ready" : "Pandoc Missing"}
          </span>
          <button type="button" className="btn btn-secondary" onClick={() => setFolderModalOpen(true)}>
            Open Folder
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setTemplateModalOpen(true)}>
            Templates
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleExportDocx}
            disabled={exporting || !activeFile}
            title="Convert LaTeX to Word (.docx) via Pandoc"
          >
            {exporting ? "Exporting..." : "Export .docx"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleSaveAndCompile}
            disabled={!activeFile}
            title="Save file and auto-compile (Ctrl+S)"
          >
            {dirty ? "Save *" : "Saved"}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => (dirty ? handleSaveAndCompile() : runCompile())}
            disabled={compiling}
            title="Compile LaTeX to PDF (Ctrl+Enter)"
          >
            {compiling ? "Compiling..." : "Compile"}
          </button>
        </div>
      </header>

      <main className="split-workspace">
        <section className="pane pane-left" aria-label="LaTeX editor">
          <div className="pane-header">
            <div className="file-tabs" role="tablist" aria-label="Project files">
              {files.map((f) => (
                <button
                  key={f}
                  type="button"
                  role="tab"
                  aria-selected={f === activeFile}
                  className={`file-tab ${f === activeFile ? "active" : ""}`}
                  onClick={() => loadFileIntoEditor(f)}
                >
                  {f}
                </button>
              ))}
            </div>
            <span className="status-text" role="status">
              {statusMsg}
            </span>
          </div>

          <div className="editor-container">
            {activeFile ? (
              <LatexEditor
                filePath={activeFile}
                value={content}
                diagnostics={diagnostics}
                onChange={setContent}
                onSave={handleSaveAndCompile}
                onCompile={() => (dirty ? handleSaveAndCompile() : runCompile())}
              />
            ) : (
              <div className="empty-state">No editable `.tex` / `.bib` files found in this folder.</div>
            )}
          </div>
        </section>

        <section className="pane pane-right" aria-label="Compiled PDF preview">
          <div className="pane-header">
            <span className="pane-title">Compiled PDF Preview</span>
            {pdfUrl && (
              <a className="btn-link" href={pdfUrl} download="paper.pdf">
                Download PDF
              </a>
            )}
          </div>

          <div className="preview-container">
            {pdfUrl ? (
              <iframe className="pdf-frame" src={pdfUrl} title="Compiled PDF preview" />
            ) : (
              <div className="preview-placeholder">
                {missingBinary ? (
                  <div className="notice-box">
                    <h3>{missingBinary === "pandoc" ? "Pandoc Not Installed Locally" : "Tectonic Not Installed Locally"}</h3>
                    <p>
                      Install <code>{missingBinary}</code> on your system PATH or run PaperForge with Docker (
                      <code>docker compose up</code>).
                    </p>
                  </div>
                ) : diagnostics.length > 0 ? (
                  <div className="notice-box notice-error">
                    <h3>Compilation Errors ({diagnostics.length})</h3>
                    <ul>
                      {diagnostics.map((d, idx) => (
                        <li key={idx}>
                          <code>
                            {d.file}:{d.line}
                          </code>{" "}
                          — {d.message}
                        </li>
                      ))}
                    </ul>
                    {compileLog && <pre className="log-pre">{compileLog}</pre>}
                  </div>
                ) : (
                  <div className="notice-box">
                    <h3>No PDF Compiled Yet</h3>
                    <p>
                      Click <strong>Compile</strong> or press <strong>Ctrl+S</strong> in the editor to build your
                      manuscript.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {folderModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Open local folder">
          <form className="modal-card" onSubmit={handleOpenFolder}>
            <h3>Open Local Project Folder</h3>
            <p className="muted">Enter the full local directory path containing your `.tex` and `.bib` files:</p>
            <input
              type="text"
              className="folder-input"
              value={folderInput}
              onChange={(e) => setFolderInput(e.target.value)}
              placeholder="C:\\path\\to\\paper"
              autoFocus
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setFolderModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Open Folder
              </button>
            </div>
          </form>
        </div>
      )}

      {templateModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Choose starter template">
          <div className="modal-card">
            <h3>Apply Starter Template</h3>
            <p className="muted">Populate the active project folder with a clean starter manuscript:</p>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={overwriteTemplate}
                onChange={(e) => setOverwriteTemplate(e.target.checked)}
              />
              <span>Overwrite existing template files (`main.tex`, `references.bib`)</span>
            </label>
            <div className="template-list">
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="template-item"
                  onClick={() => handleApplyTemplate(tpl.id)}
                >
                  <strong>{tpl.name}</strong>
                  <span className="muted">{tpl.description}</span>
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setTemplateModalOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
