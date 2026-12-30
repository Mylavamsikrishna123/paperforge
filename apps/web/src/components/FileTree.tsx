import { useMemo, useState, type FormEvent, type ReactNode } from "react";

export interface FileTreeProps {
  files: string[];
  activeFile: string;
  entryFile: string | null;
  onSelect: (relPath: string) => void;
  onCreate: (relPath: string) => Promise<void>;
  onRename: (oldPath: string, newPath: string) => Promise<void>;
  onDelete: (relPath: string) => Promise<void>;
}

interface TreeFolderNode {
  kind: "folder";
  name: string;
  path: string;
  children: TreeNode[];
}

interface TreeFileNode {
  kind: "file";
  name: string;
  path: string;
}

type TreeNode = TreeFolderNode | TreeFileNode;

function buildFileTree(files: string[]): TreeNode[] {
  const root: TreeFolderNode = { kind: "folder", name: "", path: "", children: [] };

  for (const relPath of files) {
    const parts = relPath.split("/").filter(Boolean);
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isLast = i === parts.length - 1;
      if (isLast) {
        current.children.push({ kind: "file", name: part, path: relPath });
      } else {
        const folderPath = parts.slice(0, i + 1).join("/");
        let next = current.children.find(
          (c): c is TreeFolderNode => c.kind === "folder" && c.path === folderPath
        );
        if (!next) {
          next = { kind: "folder", name: part, path: folderPath, children: [] };
          current.children.push(next);
        }
        current = next;
      }
    }
  }

  const sortChildren = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.kind === "folder") sortChildren(n.children);
    }
  };
  sortChildren(root.children);
  return root.children;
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
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  const treeNodes = useMemo(() => buildFileTree(files), [files]);

  function toggleFolder(dirPath: string) {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }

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
        {(() => {
          const renderNodes = (nodes: TreeNode[], depth: number): ReactNode[] =>
            nodes.flatMap((node) => {
              if (node.kind === "folder") {
                const isCollapsed = collapsedDirs.has(node.path);
                return [
                  <li
                    key={`dir:${node.path}`}
                    role="treeitem"
                    aria-expanded={!isCollapsed}
                    className="file-tree-folder-item"
                  >
                    <button
                      type="button"
                      className="file-tree-folder-btn"
                      style={{ paddingLeft: `${6 + depth * 12}px` }}
                      onClick={() => toggleFolder(node.path)}
                      title={node.path}
                    >
                      <span className="file-tree-caret" aria-hidden="true">
                        {isCollapsed ? "▸" : "▾"}
                      </span>
                      <span className="file-tree-folder-name">{node.name}/</span>
                    </button>
                  </li>,
                  ...(isCollapsed ? [] : renderNodes(node.children, depth + 1)),
                ];
              }

              const relPath = node.path;
              const isActive = relPath === activeFile;
              const isMain = relPath === entryFile;
              const isConfirming = confirmDelete === relPath;

              return [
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
                    <div className="file-tree-row" style={{ paddingLeft: `${4 + depth * 12}px` }}>
                      <button
                        type="button"
                        className="file-tree-select"
                        title={relPath}
                        onClick={() => {
                          setConfirmDelete(null);
                          onSelect(relPath);
                        }}
                      >
                        <span className="file-tree-name">{node.name}</span>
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
                </li>,
              ];
            });
          return renderNodes(treeNodes, 0);
        })()}
      </ul>
    </aside>
  );
}
