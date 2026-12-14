import { useEffect, useState, type FormEvent } from "react";
import {
  commitGitChanges,
  configureGitRemoteApi,
  fetchGitConflictsApi,
  fetchGitDiff,
  initGitRepo,
  pullGitRemoteApi,
  pushGitRemoteApi,
  resolveGitConflictApi,
  restoreGitCommit,
  type ConflictBlock,
  type ConflictChoice,
  type GitStatusReport,
} from "../api";

export interface GitModalProps {
  open: boolean;
  gitStatus: GitStatusReport | null;
  onClose: () => void;
  onBeforeCommitSave: () => Promise<void>;
  onStatusUpdated: (status: GitStatusReport) => void;
  onSyncedWorkspace?: (payload: { files: string[]; entryFile: string | null; status: GitStatusReport }) => Promise<void>;
  onRestored: (payload: { files: string[]; entryFile: string | null; status: GitStatusReport; hash: string }) => Promise<void>;
}

/**
 * Provides local Git repository initialization, commit creation, commit history, colorized diff inspection, and version restore.
 */
export function GitModal({
  open,
  gitStatus,
  onClose,
  onBeforeCommitSave,
  onStatusUpdated,
  onSyncedWorkspace,
  onRestored,
}: GitModalProps) {
  const [commitMsg, setCommitMsg] = useState("");
  const [remoteInput, setRemoteInput] = useState("");
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [confirmHash, setConfirmHash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [conflictFile, setConflictFile] = useState<string | null>(null);
  const [conflictBlocks, setConflictBlocks] = useState<ConflictBlock[]>([]);
  const [conflictChoices, setConflictChoices] = useState<ConflictChoice[]>([]);

  useEffect(() => {
    if (!open || !gitStatus?.isRepo) return;
    setRemoteInput(gitStatus.remoteUrl || "");
    const first = gitStatus.commits[0]?.hash || null;
    if (first && !selectedHash) {
      void handleSelectCommit(first);
    }
    if (gitStatus.conflictedFiles.length > 0) {
      void loadConflictFile(gitStatus.conflictedFiles[0]);
    } else {
      setConflictFile(null);
      setConflictBlocks([]);
    }
  }, [open, gitStatus?.isRepo, gitStatus?.conflictedFiles.length]);

  if (!open) return null;

  async function handleSelectCommit(hash: string) {
    setSelectedHash(hash);
    setConfirmHash(null);
    setDiffLoading(true);
    try {
      const res = await fetchGitDiff(hash);
      setDiffText(res.diff);
    } catch (err) {
      setDiffText(err instanceof Error ? err.message : "Failed to load diff");
    } finally {
      setDiffLoading(false);
    }
  }

  async function handleInit() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await initGitRepo();
      onStatusUpdated(res.status);
      setNotice("Initialized Git repository on branch main.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Git init failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleCommit(e: FormEvent) {
    e.preventDefault();
    const trimmed = commitMsg.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await onBeforeCommitSave();
      const res = await commitGitChanges(trimmed);
      onStatusUpdated(res.status);
      if (res.committed && res.hash) {
        setCommitMsg("");
        setNotice(`Committed ${res.hash.slice(0, 7)}: ${res.message}`);
        await handleSelectCommit(res.hash);
      } else {
        setNotice(res.reason || "Nothing to commit.");
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Commit failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleRestore(hash: string) {
    if (confirmHash !== hash) {
      setConfirmHash(hash);
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await restoreGitCommit(hash);
      setConfirmHash(null);
      await onRestored(res);
      setNotice(`Restored snapshot ${hash.slice(0, 7)} into workspace.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Restore failed");
    } finally {
      setBusy(false);
    }
  }

  async function loadConflictFile(relPath: string) {
    setConflictFile(relPath);
    try {
      const details = await fetchGitConflictsApi(relPath);
      setConflictBlocks(details.blocks);
      setConflictChoices(details.blocks.map(() => "ours"));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Failed to inspect conflict");
    }
  }

  async function handleSaveRemote(e: FormEvent) {
    e.preventDefault();
    if (!remoteInput.trim() || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await configureGitRemoteApi(remoteInput);
      onStatusUpdated(res.status);
      setNotice(`Saved remote origin: ${res.status.remoteUrl || remoteInput}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Failed to configure remote");
    } finally {
      setBusy(false);
    }
  }

  async function handlePull() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await onBeforeCommitSave();
      const res = await pullGitRemoteApi();
      onStatusUpdated(res.status);
      setNotice(res.summary);
      if (onSyncedWorkspace) {
        await onSyncedWorkspace({ files: res.files, entryFile: res.entryFile, status: res.status });
      }
      if (res.conflicts.length > 0) {
        await loadConflictFile(res.conflicts[0]);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Pull & Merge failed");
    } finally {
      setBusy(false);
    }
  }

  async function handlePush() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await pushGitRemoteApi();
      onStatusUpdated(res.status);
      setNotice(res.summary);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Push failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleResolveFile() {
    if (!conflictFile || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await resolveGitConflictApi({ path: conflictFile, choices: conflictChoices });
      onStatusUpdated(res.status);
      if (onSyncedWorkspace) {
        await onSyncedWorkspace({ files: res.files, entryFile: res.entryFile, status: res.status });
      }
      setNotice(`Resolved & staged ${conflictFile}.`);
      if (res.status.conflictedFiles.length > 0) {
        await loadConflictFile(res.status.conflictedFiles[0]);
      } else {
        setConflictFile(null);
        setConflictBlocks([]);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Conflict resolution failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Git version history">
      <div className="modal-card git-modal-card">
        <div className="git-modal-head">
          <div>
            <h3>Git History &amp; Revisions</h3>
            <p className="muted">
              {gitStatus?.available === false
                ? "Git binary is missing on PATH."
                : gitStatus?.isRepo
                  ? `Branch: ${gitStatus.branch || "main"} • ${gitStatus.changedFiles.length} uncommitted change${
                      gitStatus.changedFiles.length === 1 ? "" : "s"
                    }`
                  : "No Git repository in this project folder yet."}
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        {notice && <div className="git-notice">{notice}</div>}

        {gitStatus?.available && !gitStatus.isRepo && (
          <div className="git-init-box">
            <p>Initialize local version tracking with a standard LaTeX `.gitignore`.</p>
            <button type="button" className="btn btn-primary" onClick={handleInit} disabled={busy}>
              Initialize Git Repo
            </button>
          </div>
        )}

        {gitStatus?.available && gitStatus.isRepo && (
          <>
            <form className="git-remote-bar" onSubmit={handleSaveRemote}>
              <input
                type="text"
                className="folder-input"
                placeholder="Collaborator remote URL or local bare repo (e.g. https://... or C:\repos\paper.git)"
                value={remoteInput}
                onChange={(e) => setRemoteInput(e.target.value)}
                disabled={busy}
              />
              <button type="submit" className="btn btn-secondary" disabled={busy || !remoteInput.trim()}>
                Set Origin
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handlePull}
                disabled={busy || !gitStatus.remoteUrl}
                title="Fetch and merge collaborator changes cleanly"
              >
                Pull{gitStatus.behind > 0 ? ` (${gitStatus.behind})` : ""}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handlePush}
                disabled={busy || !gitStatus.remoteUrl || gitStatus.conflictedFiles.length > 0}
                title="Push local commits to origin"
              >
                Push{gitStatus.ahead > 0 ? ` (${gitStatus.ahead})` : ""}
              </button>
            </form>

            {gitStatus.conflictedFiles.length > 0 && (
              <div className="conflict-resolver-box" role="alert">
                <div className="visual-inspector-head">
                  <strong>
                    Resolve Merge Conflicts ({gitStatus.conflictedFiles.length} file
                    {gitStatus.conflictedFiles.length === 1 ? "" : "s"})
                  </strong>
                  <div className="ai-inline-row">
                    {gitStatus.conflictedFiles.map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={`ai-preset-chip ${conflictFile === f ? "active" : ""}`}
                        onClick={() => void loadConflictFile(f)}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>

                {conflictBlocks.map((blk, i) => (
                  <div key={blk.index} className="conflict-hunk-card">
                    <div className="ai-hunk-head">
                      <span>Conflict #{i + 1}</span>
                      <div className="ai-inline-row">
                        {(["ours", "theirs", "both"] as ConflictChoice[]).map((choice) => (
                          <button
                            key={choice}
                            type="button"
                            className={`ai-decision-btn ${conflictChoices[i] === choice ? "accepted" : ""}`}
                            onClick={() =>
                              setConflictChoices((prev) => prev.map((c, idx) => (idx === i ? choice : c)))
                            }
                          >
                            {choice === "ours" ? "Keep Mine" : choice === "theirs" ? "Take Collaborator" : "Keep Both"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="conflict-side-grid">
                      <pre className="log-pre conflict-pane">
                        <strong>Mine ({blk.oursLabel}):</strong>
                        {"\n"}
                        {blk.ours}
                      </pre>
                      <pre className="log-pre conflict-pane">
                        <strong>Collaborator ({blk.theirsLabel}):</strong>
                        {"\n"}
                        {blk.theirs}
                      </pre>
                    </div>
                  </div>
                ))}

                <div className="modal-actions">
                  <button type="button" className="btn btn-primary" onClick={handleResolveFile} disabled={busy}>
                    Apply Resolution &amp; Stage {conflictFile}
                  </button>
                </div>
              </div>
            )}

            <form className="git-commit-form" onSubmit={handleCommit}>
              <input
                type="text"
                className="folder-input"
                placeholder="Commit message (e.g. Tighten methodology tables)"
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                disabled={busy}
              />
              <button type="submit" className="btn btn-primary" disabled={busy || !commitMsg.trim()}>
                Commit
              </button>
            </form>

            {gitStatus.changedFiles.length > 0 && (
              <div className="git-changes-bar">
                {gitStatus.changedFiles.map((f) => (
                  <span key={f.path} className="git-change-chip">
                    <code>{f.status}</code> {f.path}
                  </span>
                ))}
              </div>
            )}

            <div className="git-split">
              <div className="git-history-pane">
                <h4>Commits ({gitStatus.commits.length})</h4>
                {gitStatus.commits.length === 0 ? (
                  <p className="muted">No commits yet. Write a message above to save your first snapshot.</p>
                ) : (
                  <ul className="git-commit-list">
                    {gitStatus.commits.map((c) => {
                      const active = selectedHash === c.hash;
                      const confirming = confirmHash === c.hash;
                      return (
                        <li key={c.hash} className={`git-commit-item ${active ? "active" : ""}`}>
                          <button
                            type="button"
                            className="git-commit-select"
                            onClick={() => handleSelectCommit(c.hash)}
                          >
                            <div className="git-commit-top">
                              <code>{c.shortHash}</code>
                              <span>{c.date ? new Date(c.date).toLocaleString() : ""}</span>
                            </div>
                            <div className="git-commit-msg">{c.message}</div>
                          </button>
                          <button
                            type="button"
                            className={`file-tree-icon-btn ${confirming ? "danger" : ""}`}
                            onClick={() => handleRestore(c.hash)}
                            disabled={busy}
                            title="Restore files from this commit into the editor workspace"
                          >
                            {confirming ? "Confirm?" : "Restore"}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="git-diff-pane">
                <h4>Diff Preview {selectedHash ? `(${selectedHash.slice(0, 7)})` : ""}</h4>
                {diffLoading ? (
                  <p className="muted">Loading diff...</p>
                ) : diffText ? (
                  <pre className="git-diff-pre">
                    {diffText.split(/\r?\n/).map((line, idx) => {
                      const cls =
                        line.startsWith("+") && !line.startsWith("+++")
                          ? "diff-add"
                          : line.startsWith("-") && !line.startsWith("---")
                            ? "diff-del"
                            : line.startsWith("@@")
                              ? "diff-hunk"
                              : "";
                      return (
                        <div key={idx} className={cls}>
                          {line || " "}
                        </div>
                      );
                    })}
                  </pre>
                ) : (
                  <p className="muted">Select a commit on the left to inspect its diff.</p>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
