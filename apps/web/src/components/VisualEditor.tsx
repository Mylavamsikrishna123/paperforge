import { useEffect, useRef, useState } from "react";
import { baseKeymap, setBlockType, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { EditorState, NodeSelection, type Transaction } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import type { VisualDocument } from "../visualDoc";
import { latexToProseMirror, proseMirrorToVisualDoc, visualSchema } from "../visualProseMirror";
import { serializeVisualToLatex } from "../visualDoc";

export interface VisualEditorProps {
  filePath: string;
  value: string;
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

/**
 * ProseMirror-powered WYSIWYG Visual editor backed by paperforge's lossless VisualDocument CST/AST.
 */
export function VisualEditor({ filePath, value, onChange, onSave, onCompile }: VisualEditorProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const baseVisualRef = useRef<VisualDocument | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const callbacksRef = useRef({ onChange, onSave, onCompile });
  callbacksRef.current = { onChange, onSave, onCompile };

  const [selectedAtom, setSelectedAtom] = useState<SelectedAtomState | null>(null);
  const [rawNotice, setRawNotice] = useState<number>(0);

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

  // Synchronize external updates (e.g., template apply, Git restore, accepted AI diff) cleanly into ProseMirror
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
    <div className="visual-editor-shell" aria-label="Visual LaTeX editor">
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
          <button type="button" className="visual-tool-btn" onClick={() => applyCommand(undo)} title="Undo (Ctrl+Z)">
            Undo
          </button>
          <button type="button" className="visual-tool-btn" onClick={() => applyCommand(redo)} title="Redo (Ctrl+Y)">
            Redo
          </button>
        </div>
        <span className="muted visual-hint" title="Preamble, macros, and raw blocks are preserved verbatim">
          {rawNotice} raw LaTeX block{rawNotice === 1 ? "" : "s"} preserved
        </span>
      </div>

      <div ref={mountRef} className="pm-host" />

      {selectedAtom && (
        <div className="visual-atom-inspector" aria-label="Selected block editor">
          <div className="visual-inspector-head">
            <strong>Edit {selectedAtom.kind.replace("_", " ")}</strong>
            <div className="ai-inline-row">
              <button type="button" className="btn btn-primary" onClick={applyAtomUpdate}>
                Update Block
              </button>
              <button type="button" className="btn btn-secondary" onClick={() => setSelectedAtom(null)}>
                Done
              </button>
            </div>
          </div>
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
