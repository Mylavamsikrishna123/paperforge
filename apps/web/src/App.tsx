import { Suspense, lazy, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  applyTemplate,
  compileProject,
  deleteProjectFile,
  exportDocx,
  exportProjectZip,
  fetchGitStatus,
  fetchCommentsApi,
  fetchHealth,
  fetchTemplates,
  forwardSynctex,
  importProjectZip,
  listFiles,
  openProjectFolder,
  readFile,
  renameProjectFile,
  reverseSynctex,
  saveFile,
  type CompileDiagnostic,
  type CompileOutcome,
  type GitStatusReport,
  type HealthResponse,
  type ProjectComment,
  type RequestedEngine,
  type TemplateInfo,
} from "./api";
import { extractBibEntries, type AiEditPresetId, type BibEntrySummary } from "./aiDiff";
import { loadAiSettings, saveAiSettings, type AiSettings } from "./aiProviders";
import { CompileQueue } from "./compileQueue";
import { AiEditModal } from "./components/AiEditModal";
import { AiSettingsModal } from "./components/AiSettingsModal";
import { CitationModal } from "./components/CitationModal";
import { CommentsModal } from "./components/CommentsModal";
import { DocxImportModal } from "./components/DocxImportModal";
import { FileTree } from "./components/FileTree";
import { GitModal } from "./components/GitModal";
import { LatexEditor, type EditorSelectionInfo, type JumpTarget } from "./components/LatexEditor";
import { LiveCollabModal } from "./components/LiveCollabModal";
import type { PdfHighlightTarget } from "./components/PdfViewer";
import {
  YjsRoomConnection,
  pickCollabColor,
  type CollabConnectionStatus,
  type CollabPeer,
} from "./yjsClient";

const PdfViewer = lazy(() =>
  import("./components/PdfViewer").then((m) => ({ default: m.PdfViewer }))
);
const VisualEditor = lazy(() =>
  import("./components/VisualEditor").then((m) => ({ default: m.VisualEditor }))
);

const AUTO_COMPILE_STORAGE_KEY = "paperforge.autoCompile";
const THEME_STORAGE_KEY = "paperforge.theme";
const ENGINE_STORAGE_KEY = "paperforge.engine";

function loadEnginePref(): RequestedEngine {
  try {
    const stored = window.localStorage.getItem(ENGINE_STORAGE_KEY);
    if (stored === "auto" || stored === "tectonic" || stored === "pdflatex" || stored === "xelatex" || stored === "lualatex") {
      return stored;
    }
  } catch {
    // Ignore localStorage failures in restricted environments
  }
  return "auto";
}

function loadThemePref(): "light" | "dark" {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") return stored;
  } catch {
    // Ignore localStorage failures in restricted environments
  }
  return "light";
}

function countLatexProse(text: string): { words: number; chars: number } {
  const chars = text.length;
  if (!text.trim()) return { words: 0, chars };
  const stripped = text
    .replace(/(^|[^\\])%.*$/gm, "$1")
    .replace(/\\(?:begin|end)\{[^}]*\}/g, " ")
    .replace(/\\(?:cite|citep|citet|parencite|textcite|autocite|ref|eqref|autoref|cref|label|usepackage|documentclass|bibliographystyle|bibliography|includegraphics)(?:\[[^\]]*\])?\{[^}]*\}/g, " ")
    .replace(/\\[a-zA-Z@]+\*?/g, " ")
    .replace(/[{}[\]$&_^~]/g, " ")
    .trim();
  const words = stripped ? stripped.split(/\s+/).length : 0;
  return { words, chars };
}

function loadAutoCompilePref(): boolean {
  try {
    const stored = window.localStorage.getItem(AUTO_COMPILE_STORAGE_KEY);
    if (stored === "false") return false;
    if (stored === "true") return true;
  } catch {
    // Ignore localStorage failures in restricted environments
  }
  return true;
}

function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const headingId = useId();

  useEffect(() => {
    if (!open) return;

    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };

    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);

  return (
    <div className="shortcut-help" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="btn btn-secondary"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        ?
      </button>
      <section id={panelId} className="shortcut-help-panel" aria-labelledby={headingId} hidden={!open}>
        <h2 id={headingId}>Keyboard shortcuts</h2>
        <dl>
          <dt><kbd>Ctrl+S</kbd></dt>
          <dd>Save &amp; compile</dd>
          <dt><kbd>Ctrl+Enter</kbd></dt>
          <dd>Compile to PDF</dd>
          <dt><kbd>Ctrl+Shift+J</kbd></dt>
          <dd>SyncTeX: source to PDF (LaTeX editor)</dd>
        </dl>
        <p>On macOS, use Cmd instead of Ctrl.</p>
      </section>
    </div>
  );
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [projectRoot, setProjectRoot] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [projectAssets, setProjectAssets] = useState<string[]>([]);
  const [entryFile, setEntryFile] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState("main.tex");
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [statusMsg, setStatusMsg] = useState("Loading workspace...");
  const [diagnostics, setDiagnostics] = useState<CompileDiagnostic[]>([]);
  const [compileLog, setCompileLog] = useState("");
  const [showErrorPanel, setShowErrorPanel] = useState(false);
  const [showRawLog, setShowRawLog] = useState(false);
  const [jumpTarget, setJumpTarget] = useState<JumpTarget | null>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const [synctexAvailable, setSynctexAvailable] = useState(false);
  const [pdfHighlight, setPdfHighlight] = useState<PdfHighlightTarget | null>(null);
  const [missingBinary, setMissingBinary] = useState<string | null>(null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [folderInput, setFolderInput] = useState("");
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [overwriteTemplate, setOverwriteTemplate] = useState(true);
  const [gitModalOpen, setGitModalOpen] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatusReport | null>(null);
  const [commentsModalOpen, setCommentsModalOpen] = useState(false);
  const [citationModalOpen, setCitationModalOpen] = useState(false);
  const [docxImportModalOpen, setDocxImportModalOpen] = useState(false);
  const [comments, setComments] = useState<ProjectComment[]>([]);
  const [collabModalOpen, setCollabModalOpen] = useState(false);
  const [collabConn, setCollabConn] = useState<YjsRoomConnection | null>(null);
  const [collabMeta, setCollabMeta] = useState<{
    serverUrl: string;
    roomName: string;
    userName: string;
    status: CollabConnectionStatus;
    peers: CollabPeer[];
    error: string | null;
  } | null>(null);
  const collabConnRef = useRef<YjsRoomConnection | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiEditOpen, setAiEditOpen] = useState(false);
  const [aiEditInitialPreset, setAiEditInitialPreset] = useState<AiEditPresetId>("tighten");
  const [aiEditDiagnostic, setAiEditDiagnostic] = useState<CompileDiagnostic | null>(null);
  const [editorSelection, setEditorSelection] = useState<EditorSelectionInfo | null>(null);
  const [aiSettings, setAiSettings] = useState<AiSettings>(() => loadAiSettings());
  const [editorMode, setEditorMode] = useState<"latex" | "visual">("latex");
  const [showFilesMobile, setShowFilesMobile] = useState(false);
  const [zipDragActive, setZipDragActive] = useState(false);
  const [bibEntries, setBibEntries] = useState<BibEntrySummary[]>([]);
  const [exporting, setExporting] = useState(false);
  const [autoCompile, setAutoCompile] = useState<boolean>(loadAutoCompilePref);
  const [engine, setEngine] = useState<RequestedEngine>(loadEnginePref);
  const engineRef = useRef<RequestedEngine>(engine);
  engineRef.current = engine;
  const [theme, setTheme] = useState<"light" | "dark">(loadThemePref);
  const [compileState, setCompileState] = useState<"idle" | "compiling" | "ok" | "error">("idle");
  const [lastCompileDurationMs, setLastCompileDurationMs] = useState<number | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const compileAbortRef = useRef<AbortController | null>(null);
  const entryOverrideRef = useRef<string | undefined>(undefined);
  const compileQueueRef = useRef<CompileQueue<CompileOutcome> | null>(null);
  const pendingInitialCompileRef = useRef(false);
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;
  const savedContentRef = useRef(savedContent);
  savedContentRef.current = savedContent;
  const latestContentRef = useRef(content);
  latestContentRef.current = content;

  const wordStats = useMemo(() => countLatexProse(content), [content]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore localStorage failures in restricted environments
    }
  }, [theme]);

  const dirty = content !== savedContent;

  const revokePdf = useCallback((nextUrl: string | null) => {
    setPdfUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return nextUrl;
    });
  }, []);

  const stopLiveCollab = useCallback(() => {
    if (collabConnRef.current) {
      collabConnRef.current.destroy();
      collabConnRef.current = null;
    }
    setCollabConn(null);
    setCollabMeta(null);
  }, []);

  const startLiveCollab = useCallback(
    (config: { serverUrl: string; roomName: string; token: string; userName: string }) => {
      stopLiveCollab();
      setEditorMode("latex");
      const conn = new YjsRoomConnection({
        serverUrl: config.serverUrl,
        roomName: config.roomName,
        token: config.token,
        initialText: latestContentRef.current,
        user: {
          name: config.userName,
          color: pickCollabColor(config.userName),
        },
        onStatusChange: (status) => {
          setCollabMeta((prev) => (prev ? { ...prev, status } : null));
        },
        onPeersChange: (peers) => {
          setCollabMeta((prev) => (prev ? { ...prev, peers } : null));
        },
        onSynced: () => {
          setContent(conn.ytext.toString());
        },
        onError: (msg) => {
          setCollabMeta((prev) => (prev ? { ...prev, error: msg } : null));
        },
      });
      collabConnRef.current = conn;
      setCollabConn(conn);
      setCollabMeta({
        serverUrl: config.serverUrl,
        roomName: config.roomName,
        userName: config.userName,
        status: "connecting",
        peers: conn.getPeers(),
        error: null,
      });
    },
    [stopLiveCollab]
  );

  const loadFileIntoEditor = useCallback(async (relPath: string, skipAutoSave = false) => {
    const prevFile = activeFileRef.current;
    if (prevFile && prevFile !== relPath) {
      stopLiveCollab();
    }
    if (!skipAutoSave && prevFile && prevFile !== relPath && latestContentRef.current !== savedContentRef.current) {
      await saveFile(prevFile, latestContentRef.current);
    }
    const data = await readFile(relPath);
    setActiveFile(data.path);
    setContent(data.content);
    setSavedContent(data.content);
  }, []);

  const resolveTargetEntry = useCallback(
    (entryOverride?: string) => {
      if (entryOverride) return entryOverride;
      if (activeFile.endsWith(".tex") && (!entryFile || /\\documentclass\b/.test(content))) {
        return activeFile;
      }
      return entryFile || files.find((f) => f === "main.tex") || files.find((f) => f.endsWith(".tex")) || "main.tex";
    },
    [activeFile, content, entryFile, files]
  );

  const resolveTargetEntryRef = useRef(resolveTargetEntry);
  resolveTargetEntryRef.current = resolveTargetEntry;
  const revokePdfRef = useRef(revokePdf);
  revokePdfRef.current = revokePdf;

  if (!compileQueueRef.current) {
    compileQueueRef.current = new CompileQueue<CompileOutcome>({
      compile: async () => {
        const entryOverride = entryOverrideRef.current;
        entryOverrideRef.current = undefined;

        const fileToSave = activeFileRef.current;
        const textToSave = latestContentRef.current;
        if (fileToSave && textToSave !== savedContentRef.current) {
          setStatusMsg(`Saving ${fileToSave}...`);
          const saved = await saveFile(fileToSave, textToSave);
          if (latestContentRef.current === textToSave) {
            setSavedContent(textToSave);
          }
          setFiles(saved.files);
          setEntryFile(saved.entryFile);
          void fetchGitStatus().then(setGitStatus).catch(() => {});
        }

        const targetEntry = resolveTargetEntryRef.current(entryOverride);
        const controller = new AbortController();
        compileAbortRef.current = controller;
        setStatusMsg(`Compiling ${targetEntry}...`);
        return compileProject(targetEntry, controller.signal, engineRef.current);
      },
      onStart: () => {
        setCompiling(true);
        setCompileState("compiling");
      },
      onSuccess: (_requestId, res) => {
        if (!res.ok && res.aborted) return;

        if (res.ok) {
          const url = URL.createObjectURL(res.pdfBlob);
          revokePdfRef.current(url);
          setDiagnostics(res.diagnostics);
          setShowErrorPanel(res.diagnostics.some((d) => d.severity === "error"));
          setCompileLog(res.log);
          setMissingBinary(null);
          setSynctexAvailable(res.synctexAvailable);
          setLastCompileDurationMs(res.durationMs);
          setCompileState("ok");
          const engineTag = res.engine && res.engine !== "tectonic" ? ` (${res.engine})` : "";
          setStatusMsg(`Compiled in ${res.durationMs} ms${engineTag}`);
        } else {
          const nextErrorCount = res.diagnostics.filter((d) => d.severity === "error").length;
          setDiagnostics(res.diagnostics);
          setShowErrorPanel(true);
          setCompileLog(res.log);
          setMissingBinary(res.missingBinary);
          setCompileState("error");
          setStatusMsg(
            res.missingBinary
              ? `Compiler missing: ${res.missingBinary}`
              : `Failed (${nextErrorCount} error${nextErrorCount === 1 ? "" : "s"})`
          );
        }
      },
      onError: (_requestId, err) => {
        setCompileState("error");
        setStatusMsg(err instanceof Error ? err.message : "Compile request failed");
      },
      onIdle: () => {
        setCompiling(false);
      },
    });
  }

  const handleToggleAutoCompile = useCallback((next: boolean) => {
    setAutoCompile(next);
    try {
      window.localStorage.setItem(AUTO_COMPILE_STORAGE_KEY, String(next));
    } catch {
      // Ignore localStorage failures in restricted environments
    }
  }, []);

  const handleChangeEngine = useCallback((next: RequestedEngine) => {
    setEngine(next);
    engineRef.current = next;
    try {
      window.localStorage.setItem(ENGINE_STORAGE_KEY, next);
    } catch {
      // Ignore localStorage failures in restricted environments
    }
  }, []);

  const runCompile = useCallback(async (entryOverride?: string) => {
    entryOverrideRef.current = entryOverride;
    await compileQueueRef.current?.triggerNow();
  }, []);

  const handleSaveAndCompile = useCallback(async () => {
    if (!activeFileRef.current) return;
    await runCompile();
  }, [runCompile]);

  // Auto-compile 1.5s after typing stops; edits mid-compile coalesce into a single follow-up
  useEffect(() => {
    if (!autoCompile) {
      compileQueueRef.current?.cancelScheduled();
      return;
    }
    if (!activeFile || !dirty) return;
    compileQueueRef.current?.scheduleDebounced();
  }, [autoCompile, activeFile, content, dirty]);

  useEffect(() => {
    return () => {
      compileQueueRef.current?.dispose();
      compileAbortRef.current?.abort();
      collabConnRef.current?.destroy();
    };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [h, listing, tpls, gs, initialComments] = await Promise.all([
          fetchHealth(),
          listFiles(),
          fetchTemplates(),
          fetchGitStatus().catch(() => null),
          fetchCommentsApi().catch(() => []),
        ]);
        if (!active) return;
        setHealth(h);
        setTemplates(tpls);
        if (gs) setGitStatus(gs);
        setComments(initialComments);
        setProjectRoot(listing.projectRoot);
        setFolderInput(listing.projectRoot);
        setFiles(listing.files);
        setProjectAssets(listing.assets ?? []);
        setEntryFile(listing.entryFile);
        const first = listing.entryFile || listing.files.find((f) => f === "main.tex") || listing.files[0];
        const anyEngineReady =
          h.tectonic.available || Boolean(h.engines && Object.values(h.engines).some((e) => e.available));
        if (first) {
          if (anyEngineReady && autoCompile && (listing.entryFile || first.endsWith(".tex"))) {
            pendingInitialCompileRef.current = true;
          }
          await loadFileIntoEditor(first, true);
        }
        setStatusMsg(
          anyEngineReady
            ? "Ready. Press Ctrl+S to save and compile."
            : "Ready (no LaTeX compiler on PATH; editing & saving work locally)"
        );
      } catch (err) {
        if (active) setStatusMsg(err instanceof Error ? err.message : "Failed to initialize");
      }
    })();
    return () => {
      active = false;
    };
  }, [loadFileIntoEditor]);

  useEffect(() => {
    if (!pendingInitialCompileRef.current || !activeFile) return;
    pendingInitialCompileRef.current = false;
    void runCompile();
  }, [activeFile, runCompile]);

  const resetCompileState = useCallback(() => {
    compileQueueRef.current?.invalidatePending();
    compileAbortRef.current?.abort();
    setCompiling(false);
    revokePdf(null);
    setDiagnostics([]);
    setCompileLog("");
    setShowErrorPanel(false);
    setSynctexAvailable(false);
    setPdfHighlight(null);
    setLastCompileDurationMs(null);
    setCompileState("idle");
  }, [revokePdf]);

  const handleOpenFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      stopLiveCollab();
      const res = await openProjectFolder(folderInput);
      resetCompileState();
      setProjectRoot(res.projectRoot);
      setFiles(res.files);
      setProjectAssets(res.assets ?? []);
      setEntryFile(res.entryFile);
      setFolderModalOpen(false);
      void fetchGitStatus().then(setGitStatus).catch(() => {});
      void fetchCommentsApi().then(setComments).catch(() => setComments([]));
      const first = res.entryFile || res.files.find((f) => f === "main.tex") || res.files[0];
      if (first) {
        await loadFileIntoEditor(first, true);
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
      stopLiveCollab();
      const res = await applyTemplate(templateId, overwriteTemplate);
      resetCompileState();
      setFiles(res.files);
      setProjectAssets(res.assets ?? []);
      setEntryFile(res.entryFile);
      setTemplateModalOpen(false);
      void fetchGitStatus().then(setGitStatus).catch(() => {});
      void fetchCommentsApi().then(setComments).catch(() => setComments([]));
      const first = res.entryFile || res.files.find((f) => f === "main.tex") || res.files[0];
      if (first) {
        await loadFileIntoEditor(first, true);
        if (first.endsWith(".tex") && health?.tectonic.available) {
          void runCompile(first);
        }
      }
      setStatusMsg(`Applied template '${templateId}' (${res.written.length} written, ${res.skipped.length} kept)`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to apply template");
    }
  };

  const handleCreateFile = async (relPath: string) => {
    try {
      const starter = relPath.endsWith(".tex") ? `% ${relPath}\n` : "";
      const saved = await saveFile(relPath, starter);
      setFiles(saved.files);
      setEntryFile(saved.entryFile);
      await loadFileIntoEditor(relPath);
      setStatusMsg(`Created ${relPath}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to create file");
    }
  };

  const handleRenameFile = async (oldPath: string, newPath: string) => {
    try {
      if (oldPath === activeFile && dirty) {
        await saveFile(oldPath, latestContentRef.current);
        setSavedContent(latestContentRef.current);
      }
      const res = await renameProjectFile(oldPath, newPath);
      setFiles(res.files);
      setEntryFile(res.entryFile);
      if (activeFile === oldPath) {
        setActiveFile(newPath);
      }
      setStatusMsg(`Renamed ${oldPath} -> ${newPath}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to rename file");
    }
  };

  const handleDeleteFile = async (relPath: string) => {
    try {
      const res = await deleteProjectFile(relPath);
      setFiles(res.files);
      setEntryFile(res.entryFile);
      if (activeFile === relPath) {
        const nextFile = res.entryFile || res.files[0];
        if (nextFile) {
          await loadFileIntoEditor(nextFile, true);
        } else {
          setActiveFile("");
          setContent("");
          setSavedContent("");
        }
      }
      setStatusMsg(`Deleted ${relPath}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to delete file");
    }
  };

  const handleExportDocx = async () => {
    const targetEntry = resolveTargetEntry();
    setExporting(true);
    try {
      if (dirty && activeFile) {
        const saved = await saveFile(activeFile, content);
        setSavedContent(content);
        setFiles(saved.files);
        setEntryFile(saved.entryFile);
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

  const importZipFile = async (file: File) => {
    try {
      stopLiveCollab();
      setStatusMsg(`Importing ${file.name}...`);
      const res = await importProjectZip(file);
      resetCompileState();
      setFiles(res.files);
      setProjectAssets(res.assets ?? []);
      setEntryFile(res.entryFile);
      void fetchGitStatus().then(setGitStatus).catch(() => {});
      void fetchCommentsApi().then(setComments).catch(() => setComments([]));
      const next = res.entryFile || res.files[0];
      if (next) {
        await loadFileIntoEditor(next, true);
      } else {
        setActiveFile("");
        setContent("");
        setSavedContent("");
      }
      setStatusMsg(`Imported ${res.imported} file${res.imported === 1 ? "" : "s"} from ${file.name}`);
      if (next && next.endsWith(".tex") && health?.tectonic.available) {
        void runCompile(next);
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "ZIP import failed");
    }
  };

  const handleImportZipChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await importZipFile(file);
  };

  // Keep BibTeX entries synced for CodeMirror \cite{ autocomplete
  useEffect(() => {
    let cancelled = false;
    const bibFiles = files.filter((f) => f.toLowerCase().endsWith(".bib"));
    if (bibFiles.length === 0) {
      setBibEntries([]);
      return;
    }
    (async () => {
      const bibTexts: string[] = [];
      for (const bibPath of bibFiles) {
        if (bibPath === activeFile) {
          bibTexts.push(content);
        } else {
          try {
            bibTexts.push((await readFile(bibPath)).content);
          } catch {
            // Skip unreadable bib file
          }
        }
      }
      if (!cancelled) setBibEntries(extractBibEntries(bibTexts));
    })();
    return () => {
      cancelled = true;
    };
  }, [files, activeFile, activeFile.toLowerCase().endsWith(".bib") ? content : ""]);

  const handleDownloadZip = async () => {
    try {
      if (dirty && activeFile) {
        const saved = await saveFile(activeFile, content);
        setSavedContent(content);
        setFiles(saved.files);
        setEntryFile(saved.entryFile);
      }
      const { blob, filename } = await exportProjectZip();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatusMsg(`Downloaded ${filename}`);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "ZIP export failed");
    }
  };

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;
  const diagnosticBadgeLabel = [
    errorCount > 0 ? `${errorCount} error${errorCount === 1 ? "" : "s"}` : "",
    warningCount > 0 ? `${warningCount} warning${warningCount === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(", ") || `${diagnostics.length} info`;

  const resolveMatchedFile = useCallback(
    (diagFile: string) => {
      const clean = diagFile.replace(/\\/g, "/").toLowerCase().replace(/\.tex$/i, "");
      return (
        files.find((f) => {
          const nf = f.toLowerCase();
          const sf = nf.replace(/\.tex$/i, "");
          return nf === diagFile.toLowerCase() || sf === clean || nf.endsWith(`/${diagFile.toLowerCase()}`) || sf.endsWith(`/${clean}`);
        }) || activeFile
      );
    },
    [activeFile, files]
  );

  const handleJumpToDiagnostic = async (diag: CompileDiagnostic) => {
    const matchedFile = resolveMatchedFile(diag.file);
    if (matchedFile && matchedFile !== activeFile) {
      await loadFileIntoEditor(matchedFile);
    }
    setJumpTarget({ file: matchedFile || diag.file, line: diag.line ?? 1, seq: Date.now() });
  };

  const handleOpenAiResearch = async (preset: AiEditPresetId, diag: CompileDiagnostic | null = null) => {
    if (diag) {
      const matchedFile = resolveMatchedFile(diag.file);
      if (matchedFile && matchedFile !== activeFile) {
        await loadFileIntoEditor(matchedFile);
      }
    }
    setAiEditInitialPreset(preset);
    setAiEditDiagnostic(diag);
    setAiEditOpen(true);
  };

  const handleSyncToPdf = useCallback(
    async (lineOverride?: number) => {
      if (!activeFile || !synctexAvailable) return;
      const targetLine = lineOverride ?? cursorLine;
      try {
        const res = await forwardSynctex(activeFile, targetLine);
        if (res.found) {
          setPdfHighlight({
            page: res.page,
            xPt: res.xPt,
            yPt: res.yPt,
            widthPt: res.widthPt,
            heightPt: res.heightPt,
            seq: Date.now(),
          });
          setStatusMsg(`Synced ${res.file}:${res.line} -> page ${res.page}`);
        } else {
          setStatusMsg(`No SyncTeX match for ${activeFile}:${targetLine}`);
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : "SyncTeX forward lookup failed");
      }
    },
    [activeFile, cursorLine, synctexAvailable]
  );

  const handlePdfClick = useCallback(
    async (page: number, xPt: number, yPt: number) => {
      if (!synctexAvailable) return;
      try {
        const res = await reverseSynctex(page, xPt, yPt);
        if (res.found) {
          const matchedFile =
            files.find((f) => f === res.file || f.endsWith(`/${res.file}`) || res.file.endsWith(f)) || res.file;
          if (matchedFile && matchedFile !== activeFile && files.includes(matchedFile)) {
            await loadFileIntoEditor(matchedFile);
          }
          setJumpTarget({ file: matchedFile, line: res.line, seq: Date.now() });
          setStatusMsg(`PDF page ${page} -> ${matchedFile}:${res.line}`);
        }
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : "SyncTeX reverse lookup failed");
      }
    },
    [activeFile, files, loadFileIntoEditor, synctexAvailable]
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <span className="brand-mark">P</span>
          <strong>PaperForge</strong>
          <ShortcutHelp />
          <span className="workspace-path" title={projectRoot}>
            {projectRoot || "No folder open"}
          </span>
        </div>

        <div className="toolbar-actions">
          <span
            className={`pill ${
              compileState === "ok"
                ? "pill-ok"
                : compileState === "error"
                  ? "pill-err"
                  : compileState === "compiling"
                    ? "pill-warn"
                    : "pill-neutral"
            }`}
            aria-label={`Compile status: ${compileState}`}
          >
            {compileState === "compiling"
              ? "Compiling…"
              : compileState === "ok"
                ? `Compiled in ${lastCompileDurationMs ?? 0} ms`
                : compileState === "error"
                  ? `Failed (${errorCount} error${errorCount === 1 ? "" : "s"})`
                  : "Idle"}
          </span>
          <label className="auto-toggle" title="Auto-compile 1.5s after typing stops">
            <input
              type="checkbox"
              checked={autoCompile}
              onChange={(e) => handleToggleAutoCompile(e.target.checked)}
            />
            <span>Auto-compile</span>
          </label>
          <select
            className="btn btn-secondary"
            aria-label="LaTeX engine"
            title="Select LaTeX compiler engine (Auto falls back from Tectonic to pdfLaTeX/XeLaTeX)"
            value={engine}
            onChange={(e) => handleChangeEngine(e.target.value as RequestedEngine)}
          >
            <option value="auto">Engine: Auto</option>
            <option value="tectonic" disabled={health ? !health.tectonic.available : false}>
              Tectonic{health && !health.tectonic.available ? " (missing)" : ""}
            </option>
            <option value="pdflatex" disabled={health?.engines ? !health.engines.pdflatex.available : false}>
              pdfLaTeX{health?.engines && !health.engines.pdflatex.available ? " (missing)" : ""}
            </option>
            <option value="xelatex" disabled={health?.engines ? !health.engines.xelatex.available : false}>
              XeLaTeX{health?.engines && !health.engines.xelatex.available ? " (missing)" : ""}
            </option>
            <option value="lualatex" disabled={health?.engines ? !health.engines.lualatex.available : false}>
              LuaLaTeX{health?.engines && !health.engines.lualatex.available ? " (missing)" : ""}
            </option>
          </select>
          <span className={`pill ${health?.tectonic.available ? "pill-ok" : "pill-warn"}`}>
            {health?.tectonic.available ? "Tectonic Ready" : "Tectonic Missing"}
          </span>
          <span className={`pill ${health?.pandoc.available ? "pill-ok" : "pill-warn"}`}>
            {health?.pandoc.available ? "Pandoc Ready" : "Pandoc Missing"}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setCitationModalOpen(true)}
            title="Lookup and insert citation from DOI, arXiv, or Zotero"
          >
            Cite
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setDocxImportModalOpen(true)}
            title="Import Word Track Changes (.docx) as context-anchored LaTeX diffs"
          >
            Import .docx
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
            title="Toggle light/dark theme"
          >
            {theme === "dark" ? "Light" : "Dark"}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setFolderModalOpen(true)}>
            Open Folder
          </button>
          <input
            ref={zipInputRef}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={handleImportZipChange}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => zipInputRef.current?.click()}
            title="Import a LaTeX project .zip (Prism / Overleaf)"
          >
            Import .zip
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleDownloadZip}
            disabled={files.length === 0}
            title="Download project (.zip)"
          >
            Download .zip
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => setTemplateModalOpen(true)}>
            Templates
          </button>
          <button
            type="button"
            className={`btn ${gitStatus?.conflictedFiles?.length ? "btn-danger" : "btn-secondary"}`}
            onClick={() => {
              void fetchGitStatus().then(setGitStatus).catch(() => {});
              setGitModalOpen(true);
            }}
            title="Git sync, pull/push, conflict resolver & version restore"
          >
            {gitStatus?.conflictedFiles?.length
              ? `Git (${gitStatus.conflictedFiles.length} conflict)`
              : gitStatus?.isRepo && gitStatus.changedFiles.length > 0
                ? `Git (${gitStatus.changedFiles.length})`
                : "Git"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setCommentsModalOpen(true)}
            disabled={!activeFile}
            title="View & add Git-synced review comments anchored to lines"
          >
            {comments.filter((c) => !c.resolved).length > 0
              ? `Comments (${comments.filter((c) => !c.resolved).length})`
              : "Comments"}
          </button>
          <button
            type="button"
            className={`btn ${collabMeta ? "btn-primary" : "btn-secondary"}`}
            onClick={() => setCollabModalOpen(true)}
            disabled={!activeFile}
            title="Start or inspect real-time Yjs co-editing"
          >
            {collabMeta ? `Live (${Math.max(1, collabMeta.peers.length)})` : "Live Sync"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleOpenAiResearch("tighten", null)}
            disabled={!activeFile}
            title="Diff-based AI edit & research actions (Ctrl+Shift+K)"
          >
            {editorSelection && editorSelection.to > editorSelection.from
              ? `AI Edit (${editorSelection.startLine}–${editorSelection.endLine})`
              : "AI Edit"}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleOpenAiResearch("check-citations", null)}
            disabled={!activeFile}
            title="Check .tex citations against project .bib files"
          >
            Cite Check
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setAiModalOpen(true)}
            title="Configure Claude, OpenAI, Gemini (BYOK) or local Ollama models"
          >
            AI Settings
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
          {diagnostics.length > 0 && (
            <button
              type="button"
              className={`btn ${errorCount > 0 ? "btn-danger" : "btn-secondary"}`}
              onClick={() => setShowErrorPanel((v) => !v)}
              aria-expanded={showErrorPanel}
              title="Toggle compiler error and warning panel"
            >
              {diagnosticBadgeLabel}
            </button>
          )}
        </div>
      </header>

      <main
        className={`split-workspace ${zipDragActive ? "zip-drag-active" : ""}`}
        onDragOver={(e) => {
          if (Array.from(e.dataTransfer.items || []).some((item) => item.kind === "file")) {
            e.preventDefault();
            setZipDragActive(true);
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setZipDragActive(false);
          }
        }}
        onDrop={(e) => {
          setZipDragActive(false);
          const dropped = Array.from(e.dataTransfer.files || []).find((f) => f.name.toLowerCase().endsWith(".zip"));
          if (dropped) {
            e.preventDefault();
            void importZipFile(dropped);
          }
        }}
      >
        {zipDragActive && (
          <div className="zip-drop-overlay" aria-live="polite">
            <div className="zip-drop-card">Drop .zip project archive to import into PaperForge</div>
          </div>
        )}
        <section className="pane pane-left" aria-label="LaTeX editor">
          <div className="pane-header">
            <div className="active-file-meta">
              <button
                type="button"
                className="file-tree-add-btn mobile-files-toggle"
                onClick={() => setShowFilesMobile((v) => !v)}
                aria-expanded={showFilesMobile}
              >
                {showFilesMobile ? "Hide Files" : "Files"}
              </button>
              <strong className="active-file-path">{activeFile || "No file selected"}</strong>
              {entryFile && activeFile && entryFile !== activeFile && !/\\documentclass\b/.test(content) && (
                <span className="compile-target-hint" title="Compiling this split file builds the detected main document">
                  builds {entryFile}
                </span>
              )}
              {activeFile && activeFile.toLowerCase().endsWith(".tex") && (
                <div className="mode-switch" role="group" aria-label="Editor mode">
                  <button
                    type="button"
                    className={`mode-btn ${editorMode === "latex" ? "active" : ""}`}
                    onClick={() => setEditorMode("latex")}
                    aria-pressed={editorMode === "latex"}
                  >
                    LaTeX
                  </button>
                  <button
                    type="button"
                    className={`mode-btn ${editorMode === "visual" ? "active" : ""}`}
                    onClick={() => setEditorMode("visual")}
                    aria-pressed={editorMode === "visual"}
                    title="WYSIWYG Visual mode backed by ProseMirror"
                  >
                    Visual
                  </button>
                </div>
              )}
              {synctexAvailable && activeFile.endsWith(".tex") && (
                <button
                  type="button"
                  className="file-tree-add-btn"
                  onClick={() => handleSyncToPdf()}
                  title="Jump from current source line to PDF (Ctrl+Shift+J)"
                >
                  Sync -&gt; PDF
                </button>
              )}
              {activeFile && editorSelection && editorSelection.to > editorSelection.from && (
                <button
                  type="button"
                  className="file-tree-add-btn"
                  onClick={() => void handleOpenAiResearch("tighten", null)}
                  title="Tighten, fix grammar, or convert selection with AI diff preview (Ctrl+Shift+K)"
                >
                  AI Diff Selection ({editorSelection.startLine}–{editorSelection.endLine})
                </button>
              )}
            </div>
            <span className="status-text" role="status">
              {statusMsg}
            </span>
          </div>

          <div className={`editor-split ${showFilesMobile ? "mobile-files-open" : ""}`}>
            <FileTree
              files={files}
              activeFile={activeFile}
              entryFile={entryFile}
              onSelect={(relPath) => {
                setShowFilesMobile(false);
                void loadFileIntoEditor(relPath);
              }}
              onCreate={handleCreateFile}
              onRename={handleRenameFile}
              onDelete={handleDeleteFile}
            />
            <div className="editor-container">
              {activeFile ? (
                editorMode === "visual" && activeFile.toLowerCase().endsWith(".tex") ? (
                  <Suspense fallback={<div className="empty-state">Loading Visual Mode...</div>}>
                    <VisualEditor
                      filePath={activeFile}
                      value={content}
                      projectFiles={files}
                      projectAssets={projectAssets}
                      onAssetsUpdated={setProjectAssets}
                      onStatusMessage={setStatusMsg}
                      onChange={setContent}
                      onSave={handleSaveAndCompile}
                      onCompile={() => (dirty ? handleSaveAndCompile() : runCompile())}
                    />
                  </Suspense>
                ) : (
                  <LatexEditor
                    filePath={activeFile}
                    value={content}
                    diagnostics={diagnostics}
                    jumpTarget={jumpTarget}
                    collab={collabConn}
                    bibEntries={bibEntries}
                    onChange={setContent}
                    onSave={handleSaveAndCompile}
                    onCompile={() => (dirty ? handleSaveAndCompile() : runCompile())}
                    onCursorLineChange={setCursorLine}
                    onSelectionChange={setEditorSelection}
                    onSyncToPdf={handleSyncToPdf}
                    onOpenAiEdit={() => void handleOpenAiResearch("tighten", null)}
                  />
                )
              ) : (
                <div className="empty-state">No editable `.tex` / `.bib` / `.cls` / `.sty` files found in this folder.</div>
              )}
            </div>
          </div>

          {activeFile && (
            <div className="editor-footer" aria-label="Document statistics">
              <span>
                {wordStats.words.toLocaleString()} word{wordStats.words === 1 ? "" : "s"} ·{" "}
                {wordStats.chars.toLocaleString()} char{wordStats.chars === 1 ? "" : "s"}
              </span>
              <span>Ln {cursorLine}</span>
            </div>
          )}

          {showErrorPanel && diagnostics.length > 0 && (
            <aside className="error-panel" aria-label="Compiler diagnostics">
              <div className="error-panel-head">
                <strong>
                  Diagnostics ({diagnosticBadgeLabel})
                </strong>
                <div className="error-panel-actions">
                  {compileLog && (
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => setShowRawLog((v) => !v)}
                    >
                      {showRawLog ? "Hide Log" : "Show Log"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setShowErrorPanel(false)}
                    aria-label="Close error panel"
                  >
                    Close
                  </button>
                </div>
              </div>
              <ul className="diag-list">
                {diagnostics.map((d, idx) => (
                  <li key={`${d.file}:${d.line}:${idx}`} className="diag-row">
                    <button
                      type="button"
                      className={`diag-item diag-${d.severity}`}
                      onClick={() => handleJumpToDiagnostic(d)}
                    >
                      <span className={`diag-badge badge-${d.severity}`}>
                        {d.severity === "error" ? "ERR" : d.severity === "warning" ? "WARN" : "INFO"}
                      </span>
                      <code className="diag-loc">
                        {d.line !== null ? `${d.file}:${d.line}` : d.file}
                      </code>
                      <span className="diag-msg">{d.message}</span>
                    </button>
                    <button
                      type="button"
                      className="diag-explain-btn"
                      onClick={() => void handleOpenAiResearch("explain-error", d)}
                      title="Explain this error and preview a suggested fix diff"
                    >
                      Explain &amp; Fix
                    </button>
                  </li>
                ))}
              </ul>
              {showRawLog && compileLog && <pre className="log-pre">{compileLog}</pre>}
            </aside>
          )}
        </section>

        <section className="pane pane-right" aria-label="Compiled PDF preview">
          <div className="pane-header">
            <span className="pane-title">
              Compiled PDF Preview
              {pdfUrl && compileState === "error" ? " (last good build)" : ""}
            </span>
            {pdfUrl && (
              <a className="btn-link" href={pdfUrl} download="paper.pdf">
                Download PDF
              </a>
            )}
          </div>

          <div className="preview-container">
            {pdfUrl && compileState === "error" && (
              <div className="stale-pdf-banner" role="alert">
                <span>
                  Showing last successful build — {errorCount} error{errorCount === 1 ? "" : "s"}
                </span>
                <button
                  type="button"
                  className="stale-pdf-banner-link"
                  onClick={() => setShowErrorPanel(true)}
                >
                  Open error panel
                </button>
              </div>
            )}
            {pdfUrl ? (
              <Suspense fallback={<div className="preview-placeholder">Loading PDF viewer...</div>}>
                <PdfViewer
                  pdfUrl={pdfUrl}
                  projectRoot={projectRoot}
                  synctexAvailable={synctexAvailable}
                  highlight={pdfHighlight}
                  onPageClick={handlePdfClick}
                />
              </Suspense>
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
                            {d.line !== null ? `${d.file}:${d.line}` : d.file}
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

      <GitModal
        open={gitModalOpen}
        gitStatus={gitStatus}
        onClose={() => setGitModalOpen(false)}
        onBeforeCommitSave={async () => {
          if (dirty && activeFile) {
            const textToSave = latestContentRef.current;
            const saved = await saveFile(activeFile, textToSave);
            setSavedContent(textToSave);
            setFiles(saved.files);
            setEntryFile(saved.entryFile);
          }
        }}
        onStatusUpdated={(nextStatus) => setGitStatus(nextStatus)}
        onSyncedWorkspace={async (res) => {
          setFiles(res.files);
          setEntryFile(res.entryFile);
          setGitStatus(res.status);
          void fetchCommentsApi().then(setComments).catch(() => {});
          const next = res.files.includes(activeFile) ? activeFile : res.entryFile || res.files[0];
          if (next) {
            await loadFileIntoEditor(next, true);
          }
        }}
        onRestored={async (res) => {
          resetCompileState();
          setFiles(res.files);
          setEntryFile(res.entryFile);
          setGitStatus(res.status);
          const next = res.files.includes(activeFile) ? activeFile : res.entryFile || res.files[0];
          if (next) {
            await loadFileIntoEditor(next, true);
            if (health?.tectonic.available) {
              void runCompile(res.entryFile || next);
            }
          } else {
            setActiveFile("");
            setContent("");
            setSavedContent("");
          }
          setStatusMsg(`Restored commit ${res.hash.slice(0, 7)}`);
        }}
      />

      <LiveCollabModal
        open={collabModalOpen}
        activeFile={activeFile}
        activeSession={collabMeta}
        onStartCollab={startLiveCollab}
        onStopCollab={stopLiveCollab}
        onClose={() => setCollabModalOpen(false)}
      />

      <AiSettingsModal
        open={aiModalOpen}
        settings={aiSettings}
        onChangeSettings={(next) => {
          setAiSettings(next);
          saveAiSettings(next);
        }}
        onClose={() => setAiModalOpen(false)}
      />

      <CommentsModal
        open={commentsModalOpen}
        activeFile={activeFile}
        cursorLine={cursorLine}
        comments={comments}
        onCommentsUpdated={setComments}
        onJumpToLine={(file, line) => {
          void handleJumpToDiagnostic({
            file,
            line,
            column: 1,
            severity: "info",
            message: "Comment location",
          });
        }}
        onClose={() => setCommentsModalOpen(false)}
      />

      <CitationModal
        open={citationModalOpen}
        bibFiles={files.filter((f) => f.toLowerCase().endsWith(".bib"))}
        onClose={() => setCitationModalOpen(false)}
        onAdded={(res) => {
          setFiles(res.files);
          if (activeFile.endsWith(".tex")) {
            const citeMacro = `\\cite{${res.key}}`;
            const pos = editorSelection ? editorSelection.to : content.length;
            setContent((prev) => `${prev.slice(0, pos)}${citeMacro}${prev.slice(pos)}`);
          }
          void readFile(res.bibFile)
            .then((f) => setBibEntries(extractBibEntries([f.content])))
            .catch(() => {});
          setStatusMsg(
            res.duplicate
              ? `Citation ${res.key} already exists in ${res.bibFile}; inserted \\cite{${res.key}}.`
              : `Added ${res.key} to ${res.bibFile} and inserted \\cite{${res.key}}.`
          );
        }}
      />

      <DocxImportModal
        open={docxImportModalOpen}
        onClose={() => setDocxImportModalOpen(false)}
        onApplied={(updatedFiles, count) => {
          if (activeFile && updatedFiles.includes(activeFile)) {
            void loadFileIntoEditor(activeFile, true);
          }
          setStatusMsg(`Applied ${count} Word Track Change${count === 1 ? "" : "s"} to ${updatedFiles.join(", ")}.`);
        }}
      />

      <AiEditModal
        open={aiEditOpen}
        filePath={activeFile}
        documentText={content}
        selection={editorSelection}
        projectFiles={files}
        projectAssets={projectAssets}
        diagnostics={diagnostics}
        compileLog={compileLog}
        initialPreset={aiEditInitialPreset}
        initialDiagnostic={aiEditDiagnostic}
        aiSettings={aiSettings}
        onOpenSettings={() => setAiModalOpen(true)}
        onJumpToLocation={(file, line) => {
          void handleJumpToDiagnostic({
            file,
            line,
            column: 1,
            severity: "warning",
            message: "Citation check",
          });
        }}
        onApplyDocument={(nextDoc) => {
          setContent(nextDoc);
          setStatusMsg(`Applied accepted AI diff to ${activeFile}`);
        }}
        onClose={() => setAiEditOpen(false)}
      />
    </div>
  );
}
