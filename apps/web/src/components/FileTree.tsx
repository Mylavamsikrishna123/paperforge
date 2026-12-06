import { useState, type FormEvent } from "react";

export interface FileTreeProps {
  files: string[];
  activeFile: string;
  entryFile: string | null;
  onSelect: (relPath: string) => void;
  onCreate: (relPath: string) => Promise<void>;
  onRename: (oldPath: string, newPath: string) => Promise<void>;
  onDelete: (relPath: string) => Promise<void>;
}

/**
 * Displays the workspace file list with inline create, rename, and 2-click delete actions.
 */
export function FileTree({
  files,
  activeFile,
  entryFile,
  onSelect,
  onCreate,
  onRename,
  onDelete,
}: FileTreeProps) {
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [renamingFile, setRenamingFile] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = newPath.trim().replace(/^\/+/, "");
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onCreate(trimmed);
      setNewPath("");
      setCreating(false);
    } finally {
      setBusy(false);
    }
  }

  async function handleRenameSubmit(e: FormEvent, oldPath: string) {
    e.preventDefault();
    const trimmed = renameValue.trim().replace(/^\/+/, "");
    if (!trimmed || trimmed === oldPath || busy) {
      setRenamingFile(null);
      return;
    }
    setBusy(true);
    try {
      await onRename(oldPath, trimmed);
      setRenamingFile(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteClick(relPath: string) {
    if (confirmDelete !== relPath) {
      setConfirmDelete(relPath);
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await onDelete(relPath);
      setConfirmDelete(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <aside className="file-tree" aria-label="Project file tree">
      <div className="file-tree-header">
        <span className="file-tree-title">Files</span>
        <button
          type="button"
          className="file-tree-add-btn"
          title="New file (e.g. sections/method.tex)"
          onClick={() => {
            setCreating((v) => !v);
            setConfirmDelete(null);
          }}
        >
          + New
        </button>
      </div>

      {creating && (
        <form className="file-tree-form" onSubmit={handleCreateSubmit}>
          <input
            type="text"
            className="file-tree-input"
            placeholder="sections/method.tex"
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            autoFocus
            disabled={busy}
          />
          <button type="submit" className="file-tree-action" disabled={busy}>
            Add
          </button>
        </form>
      )}

      <ul className="file-tree-list" role="tree">
        {files.map((relPath) => {
          const parts = relPath.split("/");
          const depth = parts.length - 1;
          const fileName = parts[parts.length - 1];
          const dirPrefix = depth > 0 ? parts.slice(0, -1).join("/") + "/" : "";
          const isActive = relPath === activeFile;
          const isMain = relPath === entryFile;
          const isConfirming = confirmDelete === relPath;

          return (
            <li
              key={relPath}
              role="treeitem"
              aria-selected={isActive}
              className={`file-tree-item ${isActive ? "active" : ""}`}
            >
              {renamingFile === relPath ? (
                <form
                  className="file-tree-form file-tree-rename-form"
                  onSubmit={(e) => handleRenameSubmit(e, relPath)}
                >
                  <input
                    type="text"
                    className="file-tree-input"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setRenamingFile(null);
                    }}
                    autoFocus
                    disabled={busy}
                  />
                  <button type="submit" className="file-tree-action" disabled={busy}>
                    Save
                  </button>
                </form>
              ) : (
                <div className="file-tree-row">
                  <button
                    type="button"
                    className="file-tree-select"
                    title={relPath}
                    onClick={() => {
                      setConfirmDelete(null);
                      onSelect(relPath);
                    }}
                  >
                    {dirPrefix && <span className="file-tree-dir">{dirPrefix}</span>}
                    <span className="file-tree-name">{fileName}</span>
                    {isMain && (
                      <span className="file-tree-badge" title="Detected main .tex entry">
                        MAIN
                      </span>
                    )}
                  </button>
                  <div className="file-tree-actions">
                    <button
                      type="button"
                      className="file-tree-icon-btn"
                      title={`Rename ${relPath}`}
                      aria-label={`Rename ${relPath}`}
                      disabled={busy}
                      onClick={() => {
                        setRenamingFile(relPath);
                        setRenameValue(relPath);
                        setConfirmDelete(null);
                      }}
                    >
                      Ren
                    </button>
                    <button
                      type="button"
                      className={`file-tree-icon-btn ${isConfirming ? "danger" : ""}`}
                      title={
                        isConfirming
                          ? `Click again to confirm deleting ${relPath}`
                          : `Delete ${relPath}`
                      }
                      aria-label={`Delete ${relPath}`}
                      disabled={busy || files.length <= 1}
                      onClick={() => handleDeleteClick(relPath)}
                    >
                      {isConfirming ? "Sure?" : "Del"}
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
