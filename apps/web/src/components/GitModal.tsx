import { useEffect, useState, type FormEvent } from "react";
import {
  commitGitChanges,
  fetchGitDiff,
  initGitRepo,
  restoreGitCommit,
  type GitStatusReport,
} from "../api";

export interface GitModalProps {
  open: boolean;
  gitStatus: GitStatusReport | null;
  onClose: () => void;
  onBeforeCommitSave: () => Promise<void>;
  onStatusUpdated: (status: GitStatusReport) => void;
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
  onRestored,
}: GitModalProps) {
  const [commitMsg, setCommitMsg] = useState("");
  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [confirmHash, setConfirmHash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !gitStatus?.isRepo) return;
    const first = gitStatus.commits[0]?.hash || null;
    if (first && !selectedHash) {
      void handleSelectCommit(first);
    }
  }, [open, gitStatus?.isRepo]);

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
