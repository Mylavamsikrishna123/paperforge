import { useEffect, useMemo, useRef, useState } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
import { baseKeymap, setBlockType, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, NodeSelection, type Transaction } from "prosemirror-state";
import { EditorView, type NodeView } from "prosemirror-view";
import { extractBibEntries, type BibEntrySummary } from "../aiDiff";
import { getProjectAssetUrl, readFile, uploadProjectAsset } from "../api";
import { serializeVisualToLatex, type VisualDocument } from "../visualDoc";
import { latexToProseMirror, proseMirrorToVisualDoc, visualSchema } from "../visualProseMirror";

export interface VisualEditorProps {
  filePath: string;
  value: string;
  projectFiles: string[];
  projectAssets: string[];
  onAssetsUpdated: (assets: string[]) => void;
  onStatusMessage?: (msg: string) => void;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onCompile: () => void;
}

interface SelectedAtomState {
  pos: number;
  kind: "equation" | "figure" | "table_block" | "raw_block" | "inline_math" | "cite_atom" | "ref_atom" | "raw_inline";
  primary: string;
  secondary: string;
}

const MATH_SNIPPETS = [
  { label: "a/b", latex: "\\frac{a}{b}" },
  { label: "∑", latex: "\\sum_{i=1}^{n} x_i" },
  { label: "∫", latex: "\\int_{0}^{\\infty} f(x)\\,dx" },
  { label: "α,β", latex: "\\alpha + \\beta" },
  { label: "‖·‖₂", latex: "\\|x\\|_2^2" },
];

const SUPPORTED_DROP_EXT_RE = /\.(png|jpe?g|pdf|svg|eps)$/i;
const RASTER_PREVIEW_EXT_RE = /\.(png|jpe?g|svg)$/i;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderKatexHtml(latex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(latex || "\\text{ }", {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return `<code class="pm-atom-code">${escapeHtml(latex)}</code>`;
  }
}

function sanitizeAssetRelPath(fileName: string): string {
  const base = fileName.replace(/^.*[/\\]/, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+/, "");
  const safe = base || `figure-${Date.now()}.png`;
  return `figures/${safe}`;
}

function createEquationNodeView(initialNode: PMNode): NodeView {
  const dom = document.createElement("div");
  dom.className = "pm-atom-block pm-equation-card";
  dom.contentEditable = "false";

  const tag = document.createElement("div");
  tag.className = "pm-atom-tag";
  const preview = document.createElement("div");
  preview.className = "pm-katex-display";
  dom.append(tag, preview);

  const render = (node: PMNode) => {
    const lbl = node.attrs.label ? ` — \\label{${String(node.attrs.label)}}` : "";
    tag.textContent = `Equation (${String(node.attrs.env)})${lbl}`;
    preview.innerHTML = renderKatexHtml(String(node.attrs.latex ?? ""), true);
  };
  render(initialNode);

  return {
    dom,
    update(node) {
      if (node.type.name !== "equation") return false;
      render(node);
      return true;
    },
  };
}

function createInlineMathNodeView(initialNode: PMNode): NodeView {
  const dom = document.createElement("span");
  dom.className = "pm-inline-chip pm-chip-math";
  dom.contentEditable = "false";

  const render = (node: PMNode) => {
    dom.innerHTML = renderKatexHtml(String(node.attrs.latex ?? ""), false);
  };
  render(initialNode);

  return {
    dom,
    update(node) {
      if (node.type.name !== "inline_math") return false;
      render(node);
      return true;
    },
  };
}

function createFigureNodeView(initialNode: PMNode): NodeView {
  const dom = document.createElement("div");
  dom.className = "pm-atom-block pm-figure-card";
  dom.contentEditable = "false";

  const tag = document.createElement("div");
  tag.className = "pm-atom-tag";
  const thumb = document.createElement("img");
  thumb.className = "pm-figure-thumb";
  thumb.alt = "Figure preview";
  const captionEl = document.createElement("div");
  captionEl.className = "pm-figure-caption";

  dom.append(tag, thumb, captionEl);

  const render = (node: PMNode) => {
    const imgPath = typeof node.attrs.imagePath === "string" ? node.attrs.imagePath : null;
    const cap = typeof node.attrs.caption === "string" ? node.attrs.caption : "";
    const lbl = typeof node.attrs.label === "string" && node.attrs.label ? ` (${node.attrs.label})` : "";
    tag.textContent = imgPath
      ? `Figure: ${imgPath}${lbl}`
      : node.attrs.rawBody
        ? `Figure (custom LaTeX / TikZ)${lbl}`
        : `Figure${lbl}`;

    if (imgPath && RASTER_PREVIEW_EXT_RE.test(imgPath)) {
      thumb.src = getProjectAssetUrl(imgPath);
      thumb.style.display = "block";
    } else {
      thumb.removeAttribute("src");
      thumb.style.display = "none";
    }
    captionEl.textContent = cap ? `Caption: ${cap}` : "";
    captionEl.style.display = cap ? "block" : "none";
  };
  render(initialNode);

  return {
    dom,
    update(node) {
      if (node.type.name !== "figure") return false;
      render(node);
      return true;
    },
  };
}

/**
 * ProseMirror WYSIWYG editor with live KaTeX previews, drag-and-drop image figures, and BibTeX citation picker.
 */
export function VisualEditor({
  filePath,
  value,
  projectFiles,
  projectAssets,
  onAssetsUpdated,
  onStatusMessage,
  onChange,
  onSave,
  onCompile,
}: VisualEditorProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const figureUploadRef = useRef<HTMLInputElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const baseVisualRef = useRef<VisualDocument | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const callbacksRef = useRef({ onChange, onSave, onCompile });
  callbacksRef.current = { onChange, onSave, onCompile };

  const [selectedAtom, setSelectedAtom] = useState<SelectedAtomState | null>(null);
  const [rawNotice, setRawNotice] = useState<number>(0);
  const [dragActive, setDragActive] = useState(false);

  // Citation picker state
  const [citePickerOpen, setCitePickerOpen] = useState(false);
  const [citeQuery, setCiteQuery] = useState("");
  const [bibEntries, setBibEntries] = useState<BibEntrySummary[]>([]);

  // Figure picker modal/popover state
  const [figurePickerOpen, setFigurePickerOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const bibFiles = projectFiles.filter((f) => f.toLowerCase().endsWith(".bib"));
    if (bibFiles.length === 0) {
      setBibEntries([]);
      return;
    }
    Promise.all(
      bibFiles.map(async (relPath) => {
        try {
          return (await readFile(relPath)).content;
        } catch {
          return "";
        }
      })
    ).then((contents) => {
      if (active) setBibEntries(extractBibEntries(contents));
    });
    return () => {
      active = false;
    };
  }, [projectFiles]);

  const filteredBibEntries = useMemo(() => {
    const q = citeQuery.trim().toLowerCase();
    if (!q) return bibEntries;
    return bibEntries.filter(
      (e) =>
        e.key.toLowerCase().includes(q) ||
        e.title.toLowerCase().includes(q) ||
        e.author.toLowerCase().includes(q) ||
        e.year.includes(q)
    );
  }, [bibEntries, citeQuery]);

  const liveMathPreviewHtml = useMemo(() => {
    if (!selectedAtom || (selectedAtom.kind !== "equation" && selectedAtom.kind !== "inline_math")) {
      return "";
    }
    return renderKatexHtml(selectedAtom.primary, selectedAtom.kind === "equation");
  }, [selectedAtom]);

  function extractAtomState(state: EditorState): SelectedAtomState | null {
    const sel = state.selection;
    if (!(sel instanceof NodeSelection)) return null;
    const node = sel.node;
    switch (node.type.name) {
      case "equation":
        return {
          pos: sel.from,
          kind: "equation",
          primary: String(node.attrs.latex ?? ""),
          secondary: String(node.attrs.label ?? ""),
        };
      case "figure":
        return {
          pos: sel.from,
          kind: "figure",
          primary: node.attrs.rawBody !== null ? String(node.attrs.rawBody) : String(node.attrs.imagePath ?? ""),
          secondary: String(node.attrs.caption ?? ""),
        };
      case "table_block":
        return {
          pos: sel.from,
          kind: "table_block",
          primary: String(node.attrs.caption ?? ""),
          secondary: String(node.attrs.label ?? ""),
        };
      case "raw_block":
        return {
          pos: sel.from,
          kind: "raw_block",
          primary: String(node.attrs.raw ?? ""),
          secondary: "",
        };
      case "inline_math":
        return {
          pos: sel.from,
          kind: "inline_math",
          primary: String(node.attrs.latex ?? ""),
          secondary: String(node.attrs.delimiter ?? "$"),
        };
      case "cite_atom":
        return {
          pos: sel.from,
          kind: "cite_atom",
          primary: ((node.attrs.keys as string[]) ?? []).join(", "),
          secondary: String(node.attrs.macro ?? "cite"),
        };
      case "ref_atom":
        return {
          pos: sel.from,
          kind: "ref_atom",
          primary: String(node.attrs.key ?? ""),
          secondary: String(node.attrs.macro ?? "ref"),
        };
      case "raw_inline":
        return {
          pos: sel.from,
          kind: "raw_inline",
          primary: String(node.attrs.raw ?? ""),
          secondary: "",
        };
      default:
        return null;
    }
  }

  useEffect(() => {
    if (!mountRef.current) return;

    const { visualDoc, pmDoc } = latexToProseMirror(value);
    baseVisualRef.current = visualDoc;
    lastEmittedRef.current = value;
    setRawNotice(visualDoc.blocks.filter((b) => b.type === "rawBlock").length);
    setSelectedAtom(null);

    const visualKeymap = keymap({
      "Mod-b": toggleMark(visualSchema.marks.bold),
      "Mod-i": toggleMark(visualSchema.marks.italic, { macro: "textit" }),
      "Mod-e": toggleMark(visualSchema.marks.code),
      "Mod-Shift-c": () => {
        setCitePickerOpen((v) => !v);
        return true;
      },
      "Mod-z": undo,
      "Mod-y": redo,
      "Mod-Shift-z": redo,
      "Mod-s": () => {
        callbacksRef.current.onSave();
        return true;
      },
      "Mod-Enter": () => {
        callbacksRef.current.onCompile();
        return true;
      },
    });

    const state = EditorState.create({
      doc: pmDoc,
      schema: visualSchema,
      plugins: [history(), visualKeymap, keymap(baseKeymap)],
    });

    const view = new EditorView(mountRef.current, {
      state,
      nodeViews: {
        equation: (node) => createEquationNodeView(node),
        inline_math: (node) => createInlineMathNodeView(node),
        figure: (node) => createFigureNodeView(node),
      },
      dispatchTransaction(tr: Transaction) {
        const nextState = view.state.apply(tr);
        view.updateState(nextState);
        setSelectedAtom(extractAtomState(nextState));

        if (tr.docChanged && baseVisualRef.current) {
          const nextVisual = proseMirrorToVisualDoc(nextState.doc, baseVisualRef.current);
          baseVisualRef.current = nextVisual;
          const nextTex = serializeVisualToLatex(nextVisual);
          if (nextTex !== lastEmittedRef.current) {
            lastEmittedRef.current = nextTex;
            callbacksRef.current.onChange(nextTex);
          }
        }
      },
    });

    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [filePath]);

  // Synchronize external updates cleanly into ProseMirror
  useEffect(() => {
    const view = viewRef.current;
    if (!view || value === lastEmittedRef.current) return;

    const { visualDoc, pmDoc } = latexToProseMirror(value);
    baseVisualRef.current = visualDoc;
    lastEmittedRef.current = value;
    setRawNotice(visualDoc.blocks.filter((b) => b.type === "rawBlock").length);
    setSelectedAtom(null);

    const nextState = EditorState.create({
      doc: pmDoc,
      schema: visualSchema,
      plugins: view.state.plugins,
    });
    view.updateState(nextState);
  }, [value]);

  function applyCommand(cmd: (state: EditorState, dispatch?: (tr: Transaction) => void) => boolean) {
    const view = viewRef.current;
    if (!view) return;
    cmd(view.state, view.dispatch);
    view.focus();
  }

  function insertEquationBlock() {
    const view = viewRef.current;
    if (!view) return;
    const eqNode = visualSchema.nodes.equation.create({
      blockId: `blk-eq-${Date.now()}`,
      env: "equation",
      latex: "y = ax + b",
      label: "eq:new",
    });
    const insertPos = view.state.selection.$to.after(1) || view.state.doc.content.size;
    const safePos = Math.min(insertPos, view.state.doc.content.size);
    const tr = view.state.tr.insert(safePos, eqNode);
    view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, safePos)));
    view.focus();
  }

  function insertListBlock(ordered: boolean) {
    const view = viewRef.current;
    if (!view) return;
    const listType = ordered ? visualSchema.nodes.ordered_list : visualSchema.nodes.bullet_list;
    const listNode = listType.create(
      { blockId: `blk-list-${Date.now()}` },
      [
        visualSchema.nodes.list_item.create(null, visualSchema.text("First item")),
        visualSchema.nodes.list_item.create(null, visualSchema.text("Second item")),
      ]
    );
    const insertPos = Math.min(view.state.selection.$to.after(1) || view.state.doc.content.size, view.state.doc.content.size);
    view.dispatch(view.state.tr.insert(insertPos, listNode));
    view.focus();
  }

  function insertFigureBlock(imagePath: string) {
    const view = viewRef.current;
    if (!view) return;
    const stem = imagePath.replace(/^.*[/\\]/, "").replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-");
    const figNode = visualSchema.nodes.figure.create({
      blockId: `blk-fig-${Date.now()}`,
      placement: "htbp",
      centered: true,
      imagePath,
      widthSpec: "width=0.8\\linewidth",
      caption: `Caption for ${stem || "figure"}`,
      label: `fig:${stem || "figure"}`,
      rawBody: null,
    });
    const insertPos = Math.min(view.state.selection.$to.after(1) || view.state.doc.content.size, view.state.doc.content.size);
    const tr = view.state.tr.insert(insertPos, figNode);
    view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, insertPos)));
    setFigurePickerOpen(false);
    view.focus();
  }

  async function handleImageFilesUpload(fileList: FileList | File[]) {
    const candidates = Array.from(fileList).filter((f) => SUPPORTED_DROP_EXT_RE.test(f.name));
    if (candidates.length === 0) {
      onStatusMessage?.("Drop a .png, .jpg, .jpeg, .svg, or .pdf figure file.");
      return;
    }
    for (const file of candidates) {
      const relPath = sanitizeAssetRelPath(file.name);
      try {
        const bytes = await file.arrayBuffer();
        const uploaded = await uploadProjectAsset(relPath, bytes);
        onAssetsUpdated(uploaded.assets);
        insertFigureBlock(uploaded.path);
        onStatusMessage?.(`Added figure ${uploaded.path}`);
      } catch (err) {
        onStatusMessage?.(err instanceof Error ? err.message : `Failed to upload ${file.name}`);
      }
    }
  }

  function insertOrAppendCitation(key: string) {
    const view = viewRef.current;
    if (!view) return;

    // If user currently selected a cite_atom chip, toggle/append the key cleanly
    if (selectedAtom?.kind === "cite_atom") {
      const existing = selectedAtom.primary
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      const next = existing.includes(key) ? existing.filter((k) => k !== key) : [...existing, key];
      const nextKeys = next.length > 0 ? next : [key];
      const node = view.state.doc.nodeAt(selectedAtom.pos);
      if (node && node.type.name === "cite_atom") {
        view.dispatch(view.state.tr.setNodeMarkup(selectedAtom.pos, undefined, { ...node.attrs, keys: nextKeys }));
        setCitePickerOpen(false);
        view.focus();
        return;
      }
    }

    const citeNode = visualSchema.nodes.cite_atom.create({
      macro: "cite",
      optArgs: [],
      keys: [key],
    });
    const sel = view.state.selection;
    if (sel instanceof NodeSelection) {
      const pos = Math.min(sel.to, view.state.doc.content.size);
      view.dispatch(view.state.tr.insert(pos, citeNode));
    } else {
      view.dispatch(view.state.tr.replaceSelectionWith(citeNode));
    }
    setCitePickerOpen(false);
    view.focus();
  }

  function applyAtomUpdate() {
    const view = viewRef.current;
    if (!view || !selectedAtom) return;
    const node = view.state.doc.nodeAt(selectedAtom.pos);
    if (!node) return;

    const nextAttrs = { ...node.attrs };
    if (selectedAtom.kind === "equation") {
      nextAttrs.latex = selectedAtom.primary;
      nextAttrs.label = selectedAtom.secondary.trim() || null;
    } else if (selectedAtom.kind === "figure") {
      if (node.attrs.rawBody !== null) {
        nextAttrs.rawBody = selectedAtom.primary;
      } else {
        nextAttrs.imagePath = selectedAtom.primary.trim() || null;
        nextAttrs.caption = selectedAtom.secondary;
      }
    } else if (selectedAtom.kind === "table_block") {
      nextAttrs.caption = selectedAtom.primary || null;
      nextAttrs.label = selectedAtom.secondary.trim() || null;
    } else if (selectedAtom.kind === "raw_block" || selectedAtom.kind === "raw_inline") {
      nextAttrs.raw = selectedAtom.primary;
    } else if (selectedAtom.kind === "inline_math") {
      nextAttrs.latex = selectedAtom.primary;
    } else if (selectedAtom.kind === "cite_atom") {
      nextAttrs.keys = selectedAtom.primary
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
    } else if (selectedAtom.kind === "ref_atom") {
      nextAttrs.key = selectedAtom.primary.trim();
    }

    const tr = view.state.tr.setNodeMarkup(selectedAtom.pos, undefined, nextAttrs);
    view.dispatch(tr);
    view.focus();
  }

  return (
    <div
      className={`visual-editor-shell ${dragActive ? "drag-active" : ""}`}
      aria-label="Visual LaTeX editor"
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          setDragActive(true);
        }
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        if (e.dataTransfer?.files?.length) {
          e.preventDefault();
          setDragActive(false);
          void handleImageFilesUpload(e.dataTransfer.files);
        }
      }}
    >
      <div className="visual-toolbar" role="toolbar" aria-label="Visual formatting toolbar">
        <div className="visual-toolbar-group">
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => applyCommand(setBlockType(visualSchema.nodes.section, { level: 1, starred: false }))}
            title="Convert block to \\section"
          >
            H1
          </button>
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => applyCommand(setBlockType(visualSchema.nodes.section, { level: 2, starred: false }))}
            title="Convert block to \\subsection"
          >
            H2
          </button>
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => applyCommand(setBlockType(visualSchema.nodes.section, { level: 3, starred: false }))}
            title="Convert block to \\subsubsection"
          >
            H3
          </button>
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => applyCommand(setBlockType(visualSchema.nodes.paragraph))}
            title="Convert block to paragraph"
          >
            P
          </button>
          <span className="visual-sep" />
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => applyCommand(toggleMark(visualSchema.marks.bold))}
            title="Bold (\\textbf, Ctrl+B)"
          >
            <strong>B</strong>
          </button>
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => applyCommand(toggleMark(visualSchema.marks.italic, { macro: "textit" }))}
            title="Italic (\\textit, Ctrl+I)"
          >
            <em>I</em>
          </button>
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => applyCommand(toggleMark(visualSchema.marks.code))}
            title="Code (\\texttt, Ctrl+E)"
          >
            <code>{"<>"}</code>
          </button>
          <span className="visual-sep" />
          <button type="button" className="visual-tool-btn" onClick={() => insertListBlock(false)} title="Insert bullet list">
            • List
          </button>
          <button type="button" className="visual-tool-btn" onClick={() => insertListBlock(true)} title="Insert numbered list">
            1. List
          </button>
          <button type="button" className="visual-tool-btn" onClick={insertEquationBlock} title="Insert display equation">
            + Eq
          </button>
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => {
              setFigurePickerOpen((v) => !v);
              setCitePickerOpen(false);
            }}
            title="Insert or upload a figure (or drag-and-drop image)"
          >
            + Fig
          </button>
          <button
            type="button"
            className="visual-tool-btn"
            onClick={() => {
              setCitePickerOpen((v) => !v);
              setFigurePickerOpen(false);
            }}
            title="Insert citation from project .bib (Ctrl+Shift+C)"
          >
            @ Cite
          </button>
          <span className="visual-sep" />
          <button type="button" className="visual-tool-btn" onClick={() => applyCommand(undo)} title="Undo (Ctrl+Z)">
            Undo
          </button>
          <button type="button" className="visual-tool-btn" onClick={() => applyCommand(redo)} title="Redo (Ctrl+Y)">
            Redo
          </button>
        </div>
        <span className="muted visual-hint" title="Drop .png/.jpg/.svg/.pdf anywhere; raw macros preserved">
          Drop figure or click node • {rawNotice} raw
        </span>
      </div>

      <input
        ref={figureUploadRef}
        type="file"
        accept=".png,.jpg,.jpeg,.svg,.pdf,.eps"
        hidden
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleImageFilesUpload(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {figurePickerOpen && (
        <div className="visual-popover" aria-label="Insert figure">
          <div className="visual-inspector-head">
            <strong>Insert Figure (or drag &amp; drop image onto editor)</strong>
            <div className="ai-inline-row">
              <button type="button" className="btn btn-primary" onClick={() => figureUploadRef.current?.click()}>
                Upload Image...
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setFigurePickerOpen(false)}>
                Close
              </button>
            </div>
          </div>
          {projectAssets.length > 0 ? (
            <div className="ai-preset-row">
              {projectAssets.map((asset) => (
                <button
                  key={asset}
                  type="button"
                  className="ai-preset-chip"
                  onClick={() => insertFigureBlock(asset)}
                >
                  {asset}
                </button>
              ))}
            </div>
          ) : (
            <div className="muted">No image files in project yet — drag and drop a .png/.jpg/.svg/.pdf here.</div>
          )}
        </div>
      )}

      {citePickerOpen && (
        <div className="visual-popover" aria-label="Citation picker">
          <div className="visual-inspector-head">
            <strong>Insert Citation from .bib ({bibEntries.length} entries)</strong>
            <button type="button" className="btn btn-secondary" onClick={() => setCitePickerOpen(false)}>
              Close
            </button>
          </div>
          <input
            type="text"
            className="folder-input"
            value={citeQuery}
            onChange={(e) => setCiteQuery(e.target.value)}
            placeholder="Filter by key, author, title, or year..."
            autoFocus
          />
          <ul className="visual-cite-list">
            {filteredBibEntries.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  className="visual-cite-item"
                  onClick={() => insertOrAppendCitation(entry.key)}
                >
                  <code>{entry.key}</code>
                  <span className="visual-cite-title">{entry.title || "(untitled)"}</span>
                  <span className="muted">
                    {[entry.author, entry.year].filter(Boolean).join(" • ")}
                  </span>
                </button>
              </li>
            ))}
            {filteredBibEntries.length === 0 && (
              <li className="muted">No matching BibTeX entries found in project .bib files.</li>
            )}
          </ul>
        </div>
      )}

      <div ref={mountRef} className="pm-host" />

      {selectedAtom && (
        <div className="visual-atom-inspector" aria-label="Selected block editor">
          <div className="visual-inspector-head">
            <strong>Edit {selectedAtom.kind.replace("_", " ")}</strong>
            <div className="ai-inline-row">
              {(selectedAtom.kind === "equation" || selectedAtom.kind === "inline_math") &&
                MATH_SNIPPETS.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    className="visual-tool-btn"
                    onClick={() =>
                      setSelectedAtom({
                        ...selectedAtom,
                        primary: `${selectedAtom.primary}${selectedAtom.primary ? " " : ""}${s.latex}`,
                      })
                    }
                    title={`Insert ${s.latex}`}
                  >
                    {s.label}
                  </button>
                ))}
              <button type="button" className="btn btn-primary" onClick={applyAtomUpdate}>
                Update Block
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setSelectedAtom(null)}>
                Done
              </button>
            </div>
          </div>

          {liveMathPreviewHtml && (
            <div
              className="visual-katex-live"
              dangerouslySetInnerHTML={{ __html: liveMathPreviewHtml }}
              aria-label="Live equation preview"
            />
          )}

          {selectedAtom.kind === "raw_block" ? (
            <textarea
              className="ai-prompt-textarea"
              rows={3}
              value={selectedAtom.primary}
              onChange={(e) => setSelectedAtom({ ...selectedAtom, primary: e.target.value })}
            />
          ) : (
            <div className="ai-config-grid">
              <input
                type="text"
                className="folder-input"
                value={selectedAtom.primary}
                onChange={(e) => setSelectedAtom({ ...selectedAtom, primary: e.target.value })}
                aria-label="Primary value"
              />
              {(selectedAtom.kind === "equation" ||
                selectedAtom.kind === "figure" ||
                selectedAtom.kind === "table_block") && (
                <input
                  type="text"
                  className="folder-input"
                  value={selectedAtom.secondary}
                  onChange={(e) => setSelectedAtom({ ...selectedAtom, secondary: e.target.value })}
                  placeholder={selectedAtom.kind === "equation" ? "label (optional)" : "caption / label"}
                  aria-label="Secondary value"
                />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
