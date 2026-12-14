import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AI_EDIT_PRESETS,
  applyDiffDecisions,
  buildAiEditPrompt,
  computeLineDiffHunks,
  extractAiReplacementText,
  extractBibKeys,
  findUnknownCitations,
  spliceSelectionReplacement,
  type AiEditPresetId,
  type DiffHunk,
  type HunkDecision,
} from "../aiDiff";
import { AI_PROVIDERS, sendAiChat, type AiSettings } from "../aiProviders";
import { chatOllamaBridge, readFile } from "../api";
import type { EditorSelectionInfo } from "./LatexEditor";

export interface AiEditModalProps {
  open: boolean;
  filePath: string;
  documentText: string;
  selection: EditorSelectionInfo | null;
  projectFiles: string[];
  aiSettings: AiSettings;
  onOpenSettings: () => void;
  onApplyDocument: (nextDocumentText: string) => void;
  onClose: () => void;
}

/**
 * Interactive diff-based AI editing workflow: users pick a preset/custom instruction,
 * inspect the exact text sent to the model, check BibTeX warnings, and accept/reject each hunk.
 */
export function AiEditModal({
  open,
  filePath,
  documentText,
  selection,
  projectFiles,
  aiSettings,
  onOpenSettings,
  onApplyDocument,
  onClose,
}: AiEditModalProps) {
  const [presetId, setPresetId] = useState<AiEditPresetId>("tighten");
  const [instruction, setInstruction] = useState(AI_EDIT_PRESETS[0].instruction);
  const [showSentText, setShowSentText] = useState(false);
  const [bibKeys, setBibKeys] = useState<string[]>([]);
  const [bibFileCount, setBibFileCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hunks, setHunks] = useState<DiffHunk[]>([]);
  const [noChangeNotice, setNoChangeNotice] = useState(false);
  const [unknownCitations, setUnknownCitations] = useState<string[]>([]);
  const [metaSummary, setMetaSummary] = useState<string | null>(null);

  // Snapshot target slice when modal opens so editor state remains untouched until explicit Apply
  const [snapshotDoc, setSnapshotDoc] = useState("");
  const [targetRange, setTargetRange] = useState<{
    from: number;
    to: number;
    text: string;
    startLine: number;
    endLine: number;
    isSelection: boolean;
  }>({
    from: 0,
    to: 0,
    text: "",
    startLine: 1,
    endLine: 1,
    isSelection: false,
  });

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setHunks([]);
    setNoChangeNotice(false);
    setUnknownCitations([]);
    setMetaSummary(null);
    setSnapshotDoc(documentText);

    const hasSel = Boolean(selection && selection.to > selection.from && selection.text.trim().length > 0);
    if (hasSel && selection) {
      setTargetRange({
        from: selection.from,
        to: selection.to,
        text: selection.text,
        startLine: selection.startLine,
        endLine: selection.endLine,
        isSelection: true,
      });
    } else {
      const totalLines = documentText ? documentText.split(/\r?\n/).length : 1;
      setTargetRange({
        from: 0,
        to: documentText.length,
        text: documentText,
        startLine: 1,
        endLine: totalLines,
        isSelection: false,
      });
    }
  }, [open, filePath]);

  // Load `.bib` keys dynamically so unknown citations can be flagged accurately
  useEffect(() => {
    if (!open) return;
    let active = true;
    const bibFiles = projectFiles.filter((f) => f.toLowerCase().endsWith(".bib"));
    setBibFileCount(bibFiles.length);
    if (bibFiles.length === 0) {
      setBibKeys([]);
      return;
    }

    Promise.all(
      bibFiles.map(async (relPath) => {
        if (relPath === filePath) return documentText;
        try {
          const data = await readFile(relPath);
          return data.content;
        } catch {
          return "";
        }
      })
    ).then((contents) => {
      if (!active) return;
      setBibKeys(Array.from(extractBibKeys(contents)).sort());
    });

    return () => {
      active = false;
    };
  }, [open, projectFiles, filePath]);

  const builtPrompt = useMemo(
    () =>
      buildAiEditPrompt({
        instruction,
        targetText: targetRange.text,
        filePath,
        bibKeys,
      }),
    [instruction, targetRange.text, filePath, bibKeys]
  );

  if (!open) return null;

  const providerMeta = AI_PROVIDERS[aiSettings.activeProvider];
  const activeModel = aiSettings.models[aiSettings.activeProvider] || providerMeta.defaultModel;
  const acceptedCount = hunks.filter((h) => h.decision === "accepted").length;

  function selectPreset(id: AiEditPresetId) {
    setPresetId(id);
    const found = AI_EDIT_PRESETS.find((p) => p.id === id);
    if (found && found.instruction) {
      setInstruction(found.instruction);
    }
  }

  function setHunkDecision(id: string, decision: HunkDecision) {
    setHunks((prev) => prev.map((h) => (h.id === id ? { ...h, decision } : h)));
  }

  function setAllDecisions(decision: HunkDecision) {
    setHunks((prev) => prev.map((h) => ({ ...h, decision })));
  }

  async function handleGenerateDiff(e: FormEvent) {
    e.preventDefault();
    if (busy || !targetRange.text.trim() || !instruction.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setNoChangeNotice(false);
    setHunks([]);
    setUnknownCitations([]);
    setMetaSummary(null);

    try {
      const reply = await sendAiChat(
        aiSettings,
        [
          { role: "system", content: builtPrompt.systemPrompt },
          { role: "user", content: builtPrompt.userPrompt },
        ],
        { ollamaProxyChat: chatOllamaBridge }
      );
      const proposedText = extractAiReplacementText(reply.text);
      const unknown = findUnknownCitations(proposedText, new Set(bibKeys));
      const nextHunks = computeLineDiffHunks(targetRange.text, proposedText, targetRange.startLine);

      setUnknownCitations(unknown);
      setHunks(nextHunks);
      setNoChangeNotice(nextHunks.length === 0);
      setMetaSummary(
        `${providerMeta.label} (${reply.model}) responded in ${reply.durationMs} ms`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "AI edit generation failed");
    } finally {
      setBusy(false);
    }
  }

  function handleApplyAccepted() {
    if (acceptedCount === 0) return;
    const mergedSlice = applyDiffDecisions(targetRange.text, hunks, targetRange.startLine);
    const nextDoc = spliceSelectionReplacement(snapshotDoc, targetRange.from, targetRange.to, mergedSlice);
    onApplyDocument(nextDoc);
    onClose();
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="AI Diff Assistant">
      <div className="modal-card ai-edit-modal-card">
        <div className="modal-head-row">
          <div>
            <h3>AI Diff Edit ({filePath})</h3>
            <p className="muted">
              Target:{" "}
              {targetRange.isSelection
                ? `Selected lines ${targetRange.startLine}–${targetRange.endLine} (${targetRange.text.length} chars)`
                : `Entire file (${targetRange.endLine} lines, ${targetRange.text.length} chars)`}{" "}
              • BibTeX guard: {bibKeys.length} keys ({bibFileCount} .bib file{bibFileCount === 1 ? "" : "s"})
            </p>
          </div>
          <div className="ai-inline-row">
            <button type="button" className="btn btn-secondary" onClick={onOpenSettings}>
              {providerMeta.label}: {activeModel}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Discard
            </button>
          </div>
        </div>

        <form className="ai-edit-form" onSubmit={handleGenerateDiff}>
          <div className="ai-preset-row" role="group" aria-label="Edit actions">
            {AI_EDIT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`ai-preset-chip ${presetId === preset.id ? "active" : ""}`}
                onClick={() => selectPreset(preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <textarea
            className="ai-prompt-textarea"
            rows={2}
            value={instruction}
            onChange={(e) => {
              setPresetId("custom");
              setInstruction(e.target.value);
            }}
            placeholder="Describe how to revise the selected LaTeX text..."
            aria-label="AI edit instruction"
          />

          <div className="ai-test-head">
            <button
              type="button"
              className="btn-link"
              onClick={() => setShowSentText((v) => !v)}
            >
              {showSentText ? "Hide exact text sent to model" : "Preview exact text sent to model"}
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !targetRange.text.trim() || !instruction.trim()}
            >
              {busy ? "Generating Diff..." : "Generate Diff"}
            </button>
          </div>

          {showSentText && <pre className="log-pre ai-sent-preview">{builtPrompt.exactPayloadText}</pre>}
        </form>

        {errorMsg && <div className="notice-box notice-error">{errorMsg}</div>}
        {metaSummary && <div className="muted">{metaSummary}</div>}

        {unknownCitations.length > 0 && (
          <div className="stale-pdf-banner ai-cite-warn" role="alert">
            <span>
              Citation guard: unknown key{unknownCitations.length === 1 ? "" : "s"} not found in project{" "}
              <code>.bib</code>: {unknownCitations.map((k) => `\\cite{${k}}`).join(", ")}
            </span>
          </div>
        )}

        {noChangeNotice && (
          <div className="git-notice">Model proposed no changes to the selected text.</div>
        )}

        {hunks.length > 0 && (
          <div className="ai-hunks-container">
            <div className="ai-hunks-toolbar">
              <strong>
                Review Changes ({acceptedCount} of {hunks.length} accepted)
              </strong>
              <div className="ai-inline-row">
                <button type="button" className="btn btn-secondary" onClick={() => setAllDecisions("accepted")}>
                  Accept All
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setAllDecisions("rejected")}>
                  Reject All
                </button>
              </div>
            </div>

            <div className="ai-hunks-scroll">
              {hunks.map((hunk, idx) => (
                <div key={hunk.id} className={`ai-hunk-card decision-${hunk.decision}`}>
                  <div className="ai-hunk-head">
                    <span>
                      Hunk {idx + 1} • Line {hunk.origStartLine}
                      {hunk.origLineCount > 1 ? `–${hunk.origStartLine + hunk.origLineCount - 1}` : ""}
                    </span>
                    <div className="ai-inline-row">
                      <button
                        type="button"
                        className={`ai-decision-btn ${hunk.decision === "accepted" ? "accepted" : ""}`}
                        onClick={() => setHunkDecision(hunk.id, "accepted")}
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        className={`ai-decision-btn ${hunk.decision === "rejected" ? "rejected" : ""}`}
                        onClick={() => setHunkDecision(hunk.id, "rejected")}
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                  <pre className="ai-hunk-diff">
                    {hunk.contextBefore.map((line, i) => (
                      <div key={`cb-${i}`} className="diff-line diff-ctx">
                        {"  "}
                        {line}
                      </div>
                    ))}
                    {hunk.origLines.map((line, i) => (
                      <div key={`del-${i}`} className="diff-line diff-del">
                        {"- "}
                        {line}
                      </div>
                    ))}
                    {hunk.newLines.map((line, i) => (
                      <div key={`add-${i}`} className="diff-line diff-add">
                        {"+ "}
                        {line}
                      </div>
                    ))}
                    {hunk.contextAfter.map((line, i) => (
                      <div key={`ca-${i}`} className="diff-line diff-ctx">
                        {"  "}
                        {line}
                      </div>
                    ))}
                  </pre>
                </div>
              ))}
            </div>

            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose}>
                Discard All
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={acceptedCount === 0}
                onClick={handleApplyAccepted}
              >
                Apply Accepted Changes ({acceptedCount})
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
