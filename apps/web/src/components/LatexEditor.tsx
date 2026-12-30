import { useEffect, useRef } from "react";
import { autocompletion, type CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { StreamLanguage, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";

const paperforgeHighlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.tagName, tags.macroName], color: "var(--syn-keyword)" },
  { tag: [tags.atom, tags.typeName, tags.meta], color: "var(--syn-atom)" },
  { tag: tags.string, color: "var(--syn-string)" },
  { tag: tags.comment, color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.bracket, tags.punctuation], color: "var(--syn-bracket)" },
  { tag: tags.number, color: "var(--syn-number)" },
]);
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { lintGutter, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import type { BibEntrySummary } from "../aiDiff";
import type { CompileDiagnostic } from "../api";
import type { YjsRoomConnection } from "../yjsClient";

export interface JumpTarget {
  file: string;
  line: number;
  seq: number;
}

export interface EditorSelectionInfo {
  from: number;
  to: number;
  text: string;
  startLine: number;
  endLine: number;
}

interface LatexEditorProps {
  filePath: string;
  value: string;
  diagnostics: CompileDiagnostic[];
  jumpTarget: JumpTarget | null;
  collab?: YjsRoomConnection | null;
  bibEntries?: BibEntrySummary[];
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onCompile: () => void;
  onCursorLineChange?: (line: number) => void;
  onSelectionChange?: (selection: EditorSelectionInfo) => void;
  onSyncToPdf?: (line: number) => void;
  onOpenAiEdit?: () => void;
}

const CITE_COMPLETION_RE =
  /\\(?:cite|citep|citet|parencite|textcite|autocite|nocite|footcite)[a-zA-Z*]*\s*(?:\[[^\]]*\]\s*)*\{(?:[^}]*,\s*)?([A-Za-z0-9_.:-]*)$/;

export function LatexEditor({
  filePath,
  value,
  diagnostics,
  jumpTarget,
  collab = null,
  bibEntries = [],
  onChange,
  onSave,
  onCompile,
  onCursorLineChange,
  onSelectionChange,
  onSyncToPdf,
  onOpenAiEdit,
}: LatexEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const bibEntriesRef = useRef<BibEntrySummary[]>(bibEntries);
  bibEntriesRef.current = bibEntries;
  const callbacksRef = useRef({
    onChange,
    onSave,
    onCompile,
    onCursorLineChange,
    onSelectionChange,
    onSyncToPdf,
    onOpenAiEdit,
  });
  callbacksRef.current = {
    onChange,
    onSave,
    onCompile,
    onCursorLineChange,
    onSelectionChange,
    onSyncToPdf,
    onOpenAiEdit,
  };

  useEffect(() => {
    if (!hostRef.current) return;

    const saveCompileKeymap = keymap.of([
      {
        key: "Mod-s",
        preventDefault: true,
        run: () => {
          callbacksRef.current.onSave();
          return true;
        },
      },
      {
        key: "Mod-Enter",
        preventDefault: true,
        run: () => {
          callbacksRef.current.onCompile();
          return true;
        },
      },
      {
        key: "Mod-Shift-j",
        preventDefault: true,
        run: (view) => {
          const line = view.state.doc.lineAt(view.state.selection.main.head).number;
          callbacksRef.current.onSyncToPdf?.(line);
          return true;
        },
      },
      {
        key: "Mod-Shift-k",
        preventDefault: true,
        run: () => {
          callbacksRef.current.onOpenAiEdit?.();
          return true;
        },
      },
    ]);

    const collabExtensions = collab
      ? [
          yCollab(collab.ytext, collab.awareness, { undoManager: collab.undoManager }),
          keymap.of([...yUndoManagerKeymap, ...defaultKeymap]),
        ]
      : [history(), keymap.of([...defaultKeymap, ...historyKeymap])];

    const citeCompletionSource = (context: CompletionContext) => {
      const match = context.matchBefore(CITE_COMPLETION_RE);
      if (!match) return null;
      const prefix = CITE_COMPLETION_RE.exec(match.text)?.[1] ?? "";
      const entries = bibEntriesRef.current;
      if (entries.length === 0) return null;
      return {
        from: context.pos - prefix.length,
        options: entries.map((entry) => ({
          label: entry.key,
          type: "keyword",
          detail: entry.year ? `${entry.author} (${entry.year})` : entry.author,
          info: entry.title,
        })),
        validFor: /^[A-Za-z0-9_.:-]*$/,
      };
    };

    const state = EditorState.create({
      doc: collab ? collab.ytext.toString() : value,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        lintGutter(),
        StreamLanguage.define(stex),
        syntaxHighlighting(paperforgeHighlightStyle),
        autocompletion({ override: [citeCompletionSource] }),
        saveCompileKeymap,
        ...collabExtensions,
        EditorView.lineWrapping,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            callbacksRef.current.onChange(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const sel = update.state.selection.main;
            const line = update.state.doc.lineAt(sel.head).number;
            callbacksRef.current.onCursorLineChange?.(line);
            callbacksRef.current.onSelectionChange?.({
              from: sel.from,
              to: sel.to,
              text: sel.empty ? "" : update.state.sliceDoc(sel.from, sel.to),
              startLine: update.state.doc.lineAt(sel.from).number,
              endLine: update.state.doc.lineAt(sel.to).number,
            });
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [filePath, collab]);

  // Keep editor doc synchronized when switching files or loading from disk (skipped during live Yjs ownership)
  useEffect(() => {
    if (collab) return;
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value, collab]);

function diagnosticMatchesFile(openPath: string, diagFile: string): boolean {
  if (!diagFile) return true;
  const a = openPath.replace(/\\/g, "/").toLowerCase();
  const b = diagFile.replace(/\\/g, "/").toLowerCase();
  const stripTex = (s: string) => s.replace(/\.tex$/i, "");
  return (
    a === b ||
    a.endsWith(`/${b}`) ||
    b.endsWith(`/${a}`) ||
    stripTex(a) === stripTex(b) ||
    stripTex(a).endsWith(`/${stripTex(b)}`)
  );
}

  // Map compile errors inline via CodeMirror lint diagnostics
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc;
    const cmDiagnostics: Diagnostic[] = diagnostics
      .filter((d) => diagnosticMatchesFile(filePath, d.file) && (d.line !== null || d.severity === "error"))
      .map((d) => {
        const clampedLine = Math.min(Math.max(1, d.line ?? 1), doc.lines);
        const lineInfo = doc.line(clampedLine);
        return {
          from: lineInfo.from,
          to: Math.max(lineInfo.from + 1, lineInfo.to),
          severity: d.severity,
          message: d.message,
        };
      });
    view.dispatch(setDiagnostics(view.state, cmDiagnostics));
  }, [diagnostics, filePath]);

  // Scroll and move cursor when user clicks an item in the Error Panel
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpTarget) return;
    if (jumpTarget.file && !diagnosticMatchesFile(filePath, jumpTarget.file)) return;
    const doc = view.state.doc;
    const clamped = Math.min(Math.max(1, jumpTarget.line), doc.lines);
    const lineInfo = doc.line(clamped);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
    view.focus();
  }, [jumpTarget, filePath]);

  return <div ref={hostRef} className="cm-host" aria-label="LaTeX CodeMirror editor" />;
}
