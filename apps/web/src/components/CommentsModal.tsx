import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  addCommentApi,
  deleteCommentApi,
  fetchCommentsApi,
  replyCommentApi,
  resolveCommentApi,
  type ProjectComment,
} from "../api";

const AUTHOR_STORAGE_KEY = "paperforge.collab.author";

function loadAuthorName(): string {
  try {
    return window.localStorage.getItem(AUTHOR_STORAGE_KEY) || "Coauthor";
  } catch {
    return "Coauthor";
  }
}

export interface CommentsModalProps {
  open: boolean;
  activeFile: string;
  cursorLine: number;
  comments: ProjectComment[];
  onCommentsUpdated: (next: ProjectComment[]) => void;
  onJumpToLine: (file: string, line: number) => void;
  onClose: () => void;
}

/**
 * Manages project-stored comments (`paperforge.comments.json`) tracked with Git for async peer collaboration.
 */
export function CommentsModal({
  open,
  activeFile,
  cursorLine,
  comments,
  onCommentsUpdated,
  onJumpToLine,
  onClose,
}: CommentsModalProps) {
  const [author, setAuthor] = useState<string>(loadAuthorName);
  const [body, setBody] = useState("");
  const [targetLine, setTargetLine] = useState<number>(cursorLine);
  const [filterMode, setFilterMode] = useState<"open" | "file" | "all">("open");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTargetLine(cursorLine);
    setErrMsg(null);
    void fetchCommentsApi()
      .then(onCommentsUpdated)
      .catch((err) => setErrMsg(err instanceof Error ? err.message : "Failed to load comments"));
  }, [open]);

  const visibleComments = useMemo(() => {
    return comments.filter((c) => {
      if (filterMode === "open") return !c.resolved;
      if (filterMode === "file") return c.file === activeFile;
      return true;
    });
  }, [comments, filterMode, activeFile]);

  if (!open) return null;

  function updateAuthor(next: string) {
    setAuthor(next);
    try {
      window.localStorage.setItem(AUTHOR_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!body.trim() || !activeFile || busy) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const next = await addCommentApi({
        file: activeFile,
        line: targetLine,
        author: author.trim() || "Coauthor",
        body,
      });
      onCommentsUpdated(next);
      setBody("");
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Failed to save comment");
    } finally {
      setBusy(false);
    }
  }

  async function handleReply(commentId: string) {
    const draft = (replyDrafts[commentId] ?? "").trim();
    if (!draft || busy) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const next = await replyCommentApi(commentId, { author: author.trim() || "Coauthor", body: draft });
      onCommentsUpdated(next);
      setReplyDrafts((prev) => ({ ...prev, [commentId]: "" }));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Reply failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Project Comments">
      <div className="modal-card git-modal-card">
        <div className="modal-head-row">
          <div>
            <h3>Project Review Comments (Git-Synced)</h3>
            <p className="muted">
              Stored in <code>paperforge.comments.json</code> inside your project folder so comments travel in Git
              commits and auto-merge cleanly.
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        <form className="comment-compose-form" onSubmit={handleAddComment}>
          <div className="ai-config-grid">
            <div className="ai-field">
              <label htmlFor="comment-author">Your name</label>
              <input
                id="comment-author"
                type="text"
                className="folder-input"
                value={author}
                onChange={(e) => updateAuthor(e.target.value)}
                placeholder="Coauthor name"
              />
            </div>
            <div className="ai-field">
              <label htmlFor="comment-line">Target location ({activeFile})</label>
              <input
                id="comment-line"
                type="number"
                min={1}
                className="folder-input"
                value={targetLine}
                onChange={(e) => setTargetLine(Math.max(1, Number(e.target.value) || 1))}
              />
            </div>
          </div>

          <div className="ai-inline-row">
            <input
              type="text"
              className="folder-input"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={`Add comment on ${activeFile}:${targetLine}...`}
              disabled={!activeFile || busy}
            />
            <button type="submit" className="btn btn-primary" disabled={!activeFile || !body.trim() || busy}>
              Add Comment
            </button>
          </div>
        </form>

        {errMsg && <div className="notice-box notice-error">{errMsg}</div>}

        <div className="ai-preset-row">
          <button
            type="button"
            className={`ai-preset-chip ${filterMode === "open" ? "active" : ""}`}
            onClick={() => setFilterMode("open")}
          >
            Unresolved ({comments.filter((c) => !c.resolved).length})
          </button>
          <button
            type="button"
            className={`ai-preset-chip ${filterMode === "file" ? "active" : ""}`}
            onClick={() => setFilterMode("file")}
          >
            Current file ({comments.filter((c) => c.file === activeFile).length})
          </button>
          <button
            type="button"
            className={`ai-preset-chip ${filterMode === "all" ? "active" : ""}`}
            onClick={() => setFilterMode("all")}
          >
            All ({comments.length})
          </button>
        </div>

        <div className="comments-scroll">
          {visibleComments.length === 0 ? (
            <p className="muted">No comments matching this filter.</p>
          ) : (
            visibleComments.map((c) => (
              <div key={c.id} className={`comment-card ${c.resolved ? "resolved" : ""}`}>
                <div className="comment-head">
                  <div className="ai-inline-row">
                    <strong>{c.author}</strong>
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => {
                        onJumpToLine(c.file, c.line);
                        onClose();
                      }}
                    >
                      {c.file}:{c.line}
                    </button>
                    <span className="muted">{new Date(c.createdAt).toLocaleString()}</span>
                  </div>
                  <div className="ai-inline-row">
                    <button
                      type="button"
                      className="visual-tool-btn"
                      onClick={() => void resolveCommentApi(c.id, !c.resolved).then(onCommentsUpdated)}
                      disabled={busy}
                    >
                      {c.resolved ? "Reopen" : "Resolve"}
                    </button>
                    <button
                      type="button"
                      className="visual-tool-btn"
                      onClick={() => void deleteCommentApi(c.id).then(onCommentsUpdated)}
                      disabled={busy}
                    >
                      Delete
                    </button>
                  </div>
                </div>
                <p className="ai-reply-text">{c.body}</p>

                {c.replies.length > 0 && (
                  <div className="comment-replies">
                    {c.replies.map((r) => (
                      <div key={r.id} className="comment-reply-item">
                        <strong>{r.author}:</strong> {r.body}
                      </div>
                    ))}
                  </div>
                )}

                <div className="ai-inline-row">
                  <input
                    type="text"
                    className="folder-input"
                    value={replyDrafts[c.id] ?? ""}
                    onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                    placeholder="Write a reply..."
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleReply(c.id);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void handleReply(c.id)}
                    disabled={busy || !(replyDrafts[c.id] ?? "").trim()}
                  >
                    Reply
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
