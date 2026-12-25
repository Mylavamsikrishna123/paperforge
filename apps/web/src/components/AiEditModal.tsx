import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  AI_EDIT_PRESETS,
  TARGET_JOURNAL_STYLES,
  applyDiffDecisions,
  auditProjectCitations,
  buildAiEditPrompt,
  computeLineDiffHunks,
  extractAiReplacementText,
  extractBibKeys,
  extractErrorContextWindow,
  findMissingFigureAssets,
  findUnknownCitations,
  parseExplainAndFixReply,
  spliceSelectionReplacement,
  type AiEditPresetId,
  type CitationAuditReport,
  type DiffHunk,
  type HunkDecision,
} from "../aiDiff";
import { AI_PROVIDERS, sendAiChat, type AiSettings } from "../aiProviders";
import { chatOllamaBridge, readFile, type CompileDiagnostic } from "../api";
import type { EditorSelectionInfo } from "./LatexEditor";

export interface AiEditModalProps {
  open: boolean;
  filePath: string;
  documentText: string;
  selection: EditorSelectionInfo | null;
  projectFiles: string[];
  projectAssets: string[];
  diagnostics: CompileDiagnostic[];
  compileLog: string;
  initialPreset?: AiEditPresetId;
  initialDiagnostic?: CompileDiagnostic | null;
  aiSettings: AiSettings;
  onOpenSettings: () => void;
  onJumpToLocation?: (file: string, line: number) => void;
  onApplyDocument: (nextDocumentText: string) => void;
  onClose: () => void;
}

/**
 * Interactive diff-based AI & research assistant supporting prose edits,
 * compile-error diagnosis + fixes, figure/table generation, BibTeX citation audits,
 * and target-journal style rewrites with per-hunk acceptance.
 */
export function AiEditModal({
  open,
  filePath,
  documentText,
  selection,
  projectFiles,
  projectAssets,
  diagnostics,
  compileLog,
  initialPreset = "tighten",
  initialDiagnostic = null,
  aiSettings,
  onOpenSettings,
  onJumpToLocation,
  onApplyDocument,
  onClose,
}: AiEditModalProps) {
  const [presetId, setPresetId] = useState<AiEditPresetId>(initialPreset);
  const [instruction, setInstruction] = useState(
    () => AI_EDIT_PRESETS.find((p) => p.id === initialPreset)?.instruction ?? AI_EDIT_PRESETS[0].instruction
  );
  const [journalId, setJournalId] = useState<string>(TARGET_JOURNAL_STYLES[0].id);
  const [customJournal, setCustomJournal] = useState("");
  const [selectedDiagIdx, setSelectedDiagIdx] = useState<number>(0);

  const [showSentText, setShowSentText] = useState(false);
  const [bibKeys, setBibKeys] = useState<string[]>([]);
  const [bibFileCount, setBibFileCount] = useState(0);
  const [citationAudit, setCitationAudit] = useState<CitationAuditReport | null>(null);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [explanationText, setExplanationText] = useState<string | null>(null);
  const [hunks, setHunks] = useState<DiffHunk[]>([]);
  const [noChangeNotice, setNoChangeNotice] = useState(false);
  const [unknownCitations, setUnknownCitations] = useState<string[]>([]);
  const [missingAssets, setMissingAssets] = useState<string[]>([]);
  const [metaSummary, setMetaSummary] = useState<string | null>(null);

  // Snapshot target slice when modal or error context initializes so editor state never mutates until explicit Apply
  const [snapshotDoc, setSnapshotDoc] = useState("");
  const [targetRange, setTargetRange] = useState<{
    from: number;
    to: number;
    text: string;
    startLine: number;
    endLine: number;
    modeLabel: string;
  }>({
    from: 0,
    to: 0,
    text: "",
    startLine: 1,
    endLine: 1,
    modeLabel: "Entire file",
  });

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setExplanationText(null);
    setHunks([]);
    setNoChangeNotice(false);
    setUnknownCitations([]);
    setMissingAssets([]);
    setMetaSummary(null);
    setSnapshotDoc(documentText);

    const startPreset = initialPreset || "tighten";
    setPresetId(startPreset);
    const presetObj = AI_EDIT_PRESETS.find((p) => p.id === startPreset);
    if (presetObj && presetObj.instruction) {
      setInstruction(presetObj.instruction);
    }

    let diagIdx = 0;
    if (initialDiagnostic) {
      const foundIdx = diagnostics.indexOf(initialDiagnostic);
      if (foundIdx >= 0) diagIdx = foundIdx;
    }
    setSelectedDiagIdx(diagIdx);

    const hasSel = Boolean(selection && selection.to > selection.from && selection.text.trim().length > 0);
    if (hasSel && selection) {
      setTargetRange({
        from: selection.from,
        to: selection.to,
        text: selection.text,
        startLine: selection.startLine,
        endLine: selection.endLine,
        modeLabel: `Selected lines ${selection.startLine}–${selection.endLine}`,
      });
    } else if (startPreset === "explain-error" && (initialDiagnostic || diagnostics[diagIdx])) {
      const targetDiag = initialDiagnostic || diagnostics[diagIdx];
      const win = extractErrorContextWindow(documentText, targetDiag?.line ?? null, 12);
      setTargetRange({
        from: win.fromOffset,
        to: win.toOffset,
        text: win.text,
        startLine: win.startLine,
        endLine: win.endLine,
        modeLabel: `Error window lines ${win.startLine}–${win.endLine}`,
      });
    } else {
      const totalLines = documentText ? documentText.split(/\r?\n/).length : 1;
      setTargetRange({
        from: 0,
        to: documentText.length,
        text: documentText,
        startLine: 1,
        endLine: totalLines,
        modeLabel: `Entire file (${totalLines} lines)`,
      });
    }
  }, [open, filePath, initialPreset, initialDiagnostic]);

  // Load project `.tex` + `.bib` files dynamically to run instant BibTeX citation audit and populate AI citation constraints
  useEffect(() => {
    if (!open) return;
    let active = true;
    const bibFiles = projectFiles.filter((f) => f.toLowerCase().endsWith(".bib"));
    const texFiles = projectFiles.filter((f) => f.toLowerCase().endsWith(".tex"));
    setBibFileCount(bibFiles.length);

    Promise.all([
      Promise.all(
        bibFiles.map(async (relPath) => {
          if (relPath === filePath) return documentText;
          try {
            return (await readFile(relPath)).content;
          } catch {
            return "";
          }
        })
      ),
      Promise.all(
        texFiles.map(async (relPath) => {
          if (relPath === filePath) return { file: relPath, content: documentText };
          try {
            return { file: relPath, content: (await readFile(relPath)).content };
          } catch {
            return { file: relPath, content: "" };
          }
        })
      ),
    ]).then(([bibContents, texDocs]) => {
      if (!active) return;
      setBibKeys(Array.from(extractBibKeys(bibContents)).sort());
      setCitationAudit(auditProjectCitations(texDocs, bibContents));
    });

    return () => {
      active = false;
    };
  }, [open, projectFiles, filePath]);

  const activeDiagnostic =
    presetId === "explain-error" ? diagnostics[selectedDiagIdx] ?? initialDiagnostic ?? null : null;

  const journalGuidance = useMemo(() => {
    if (presetId !== "journal-style") return undefined;
    if (journalId === "custom") return customJournal.trim() || "Target formal peer-reviewed journal style.";
    return TARGET_JOURNAL_STYLES.find((j) => j.id === journalId)?.guidance;
  }, [presetId, journalId, customJournal]);

  const builtPrompt = useMemo(
    () =>
      buildAiEditPrompt({
        presetId,
        instruction,
        targetText: targetRange.text,
        filePath,
        bibKeys,
        projectAssets,
        diagnostic: activeDiagnostic
          ? {
              file: activeDiagnostic.file,
              line: activeDiagnostic.line,
              severity: activeDiagnostic.severity,
              message: activeDiagnostic.message,
              raw: activeDiagnostic.raw,
              logExcerpt: compileLog,
            }
          : null,
        journalGuidance,
      }),
    [presetId, instruction, targetRange.text, filePath, bibKeys, projectAssets, activeDiagnostic, compileLog, journalGuidance]
  );

  if (!open) return null;

  const providerMeta = AI_PROVIDERS[aiSettings.activeProvider];
  const activeModel = aiSettings.models[aiSettings.activeProvider] || providerMeta.defaultModel;
  const acceptedCount = hunks.filter((h) => h.decision === "accepted").length;

  function selectPreset(id: AiEditPresetId) {
    setPresetId(id);
    setExplanationText(null);
    const found = AI_EDIT_PRESETS.find((p) => p.id === id);
    if (found && found.instruction) {
      setInstruction(found.instruction);
    }
    if (id === "explain-error" && (!selection || selection.to <= selection.from) && diagnostics[selectedDiagIdx]) {
      const win = extractErrorContextWindow(snapshotDoc, diagnostics[selectedDiagIdx].line, 12);
      setTargetRange({
        from: win.fromOffset,
        to: win.toOffset,
        text: win.text,
        startLine: win.startLine,
        endLine: win.endLine,
        modeLabel: `Error window lines ${win.startLine}–${win.endLine}`,
      });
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
    setExplanationText(null);
    setNoChangeNotice(false);
    setHunks([]);
    setUnknownCitations([]);
    setMissingAssets([]);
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

      let proposedText: string;
      if (presetId === "explain-error") {
        const parsed = parseExplainAndFixReply(reply.text);
        setExplanationText(parsed.explanation || null);
        proposedText = parsed.replacement || targetRange.text;
      } else {
        proposedText = extractAiReplacementText(reply.text);
      }

      const unknown = findUnknownCitations(proposedText, new Set(bibKeys));
      const badAssets = findMissingFigureAssets(proposedText, projectAssets);
      const nextHunks = computeLineDiffHunks(targetRange.text, proposedText, targetRange.startLine);

      setUnknownCitations(unknown);
      setMissingAssets(badAssets);
      setHunks(nextHunks);
      setNoChangeNotice(nextHunks.length === 0);
      setMetaSummary(`${providerMeta.label} (${reply.model}) responded in ${reply.durationMs} ms`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "AI action failed");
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
            <h3>AI Research &amp; Diff Assistant ({filePath})</h3>
            <p className="muted">
              Target: {targetRange.modeLabel} ({targetRange.text.length} chars) • BibTeX guard: {bibKeys.length} keys (
              {bibFileCount} .bib) • Assets: {projectAssets.length}
            </p>
          </div>
          <div className="ai-inline-row">
            <button type="button" className="btn btn-secondary" onClick={onOpenSettings}>
              {providerMeta.label}: {activeModel}
            </button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              {hunks.length > 0 ? "Discard" : "Close"}
            </button>
          </div>
        </div>

        <form className="ai-edit-form" onSubmit={handleGenerateDiff}>
          <div className="ai-preset-row" role="group" aria-label="AI and research actions">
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

          {presetId === "explain-error" && (
            <div className="ai-subpanel">
              {diagnostics.length > 0 ? (
                <div className="ai-field">
                  <label htmlFor="ai-diag-select">Compile diagnostic to explain &amp; fix</label>
                  <select
                    id="ai-diag-select"
                    className="folder-input"
                    value={selectedDiagIdx}
                    onChange={(e) => {
                      const nextIdx = Number(e.target.value);
                      setSelectedDiagIdx(nextIdx);
                      const d = diagnostics[nextIdx];
                      if (d && (!selection || selection.to <= selection.from)) {
                        const win = extractErrorContextWindow(snapshotDoc, d.line, 12);
                        setTargetRange({
                          from: win.fromOffset,
                          to: win.toOffset,
                          text: win.text,
                          startLine: win.startLine,
                          endLine: win.endLine,
                          modeLabel: `Error window lines ${win.startLine}–${win.endLine}`,
                        });
                      }
                    }}
                  >
                    {diagnostics.map((d, i) => (
                      <option key={i} value={i}>
                        [{d.severity.toUpperCase()}] {d.file}:{d.line ?? "?"} — {d.message}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="muted">No compiler diagnostics are currently reported; describe an error below.</div>
              )}
            </div>
          )}

          {presetId === "journal-style" && (
            <div className="ai-config-grid ai-subpanel">
              <div className="ai-field">
                <label htmlFor="ai-journal-select">Target journal style</label>
                <select
                  id="ai-journal-select"
                  className="folder-input"
                  value={journalId}
                  onChange={(e) => setJournalId(e.target.value)}
                >
                  {TARGET_JOURNAL_STYLES.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.label}
                    </option>
                  ))}
                  <option value="custom">Custom journal...</option>
                </select>
              </div>
              {journalId === "custom" ? (
                <div className="ai-field">
                  <label htmlFor="ai-journal-custom">Custom venue / guidelines</label>
                  <input
                    id="ai-journal-custom"
                    type="text"
                    className="folder-input"
                    value={customJournal}
                    onChange={(e) => setCustomJournal(e.target.value)}
                    placeholder="e.g. NeurIPS 2026 camera-ready concise style"
                  />
                </div>
              ) : (
                <div className="ai-field">
                  <label>Style notes</label>
                  <span className="muted">{journalGuidance}</span>
                </div>
              )}
            </div>
          )}

          {presetId === "check-citations" && citationAudit && (
            <div className="ai-subpanel ai-cite-audit" aria-label="BibTeX citation audit">
              <div className="ai-test-head">
                <strong>
                  Project Citation Audit ({citationAudit.totalReferences} citations across .tex vs{" "}
                  {citationAudit.knownKeys.length} .bib keys)
                </strong>
                <span className="muted">
                  {citationAudit.unknownCitations.length === 0
                    ? "All citations match .bib"
                    : `${citationAudit.unknownCitations.length} missing key(s)`}
                </span>
              </div>
              {citationAudit.unknownCitations.length > 0 && (
                <ul className="ai-audit-list">
                  {citationAudit.unknownCitations.map((occ, i) => (
                    <li key={`${occ.file}:${occ.line}:${occ.key}:${i}`}>
                      <button
                        type="button"
                        className="btn-link"
                        onClick={() => {
                          onJumpToLocation?.(occ.file, occ.line);
                          onClose();
                        }}
                      >
                        {occ.file}:{occ.line}
                      </button>{" "}
                      — unknown key <code>{occ.key}</code> in <code>{occ.macro}</code>
                    </li>
                  ))}
                </ul>
              )}
              {citationAudit.unusedBibKeys.length > 0 && (
                <div className="muted">
                  Uncited .bib keys ({citationAudit.unusedBibKeys.length}):{" "}
                  <code>{citationAudit.unusedBibKeys.slice(0, 12).join(", ")}</code>
                  {citationAudit.unusedBibKeys.length > 12 ? "…" : ""}
                </div>
              )}
            </div>
          )}

          <textarea
            className="ai-prompt-textarea"
            rows={2}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Describe how to revise or generate LaTeX..."
            aria-label="AI edit instruction"
          />

          <div className="ai-test-head">
            <button type="button" className="btn-link" onClick={() => setShowSentText((v) => !v)}>
              {showSentText ? "Hide exact text sent to model" : "Preview exact text sent to model"}
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busy || !targetRange.text.trim() || !instruction.trim()}
            >
              {busy
                ? "Running..."
                : presetId === "explain-error"
                  ? "Explain Error & Generate Fix Diff"
                  : "Generate Diff"}
            </button>
          </div>

          {showSentText && <pre className="log-pre ai-sent-preview">{builtPrompt.exactPayloadText}</pre>}
        </form>

        {errorMsg && <div className="notice-box notice-error">{errorMsg}</div>}
        {metaSummary && <div className="muted">{metaSummary}</div>}

        {explanationText && (
          <div className="git-notice">
            <strong>Diagnosis:</strong> {explanationText}
          </div>
        )}

        {unknownCitations.length > 0 && (
          <div className="stale-pdf-banner ai-cite-warn" role="alert">
            <span>
              Citation guard: unknown key{unknownCitations.length === 1 ? "" : "s"} not found in project{" "}
              <code>.bib</code>: {unknownCitations.map((k) => `\\cite{${k}}`).join(", ")}
            </span>
          </div>
        )}

        {missingAssets.length > 0 && (
          <div className="stale-pdf-banner ai-cite-warn" role="alert">
            <span>
              Asset guard: missing <code>\includegraphics</code> path{missingAssets.length === 1 ? "" : "s"}:{" "}
              {missingAssets.join(", ")} (would fail compilation unless added to project)
            </span>
          </div>
        )}

        {noChangeNotice && <div className="git-notice">Model proposed no changes to the target lines.</div>}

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
