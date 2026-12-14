import { useState, type FormEvent } from "react";
import {
  getDefaultSyncServerUrl,
  type CollabConnectionStatus,
  type CollabPeer,
} from "../yjsClient";

export interface LiveCollabModalProps {
  open: boolean;
  activeFile: string;
  activeSession: {
    serverUrl: string;
    roomName: string;
    userName: string;
    status: CollabConnectionStatus;
    peers: CollabPeer[];
    error: string | null;
  } | null;
  onStartCollab: (config: { serverUrl: string; roomName: string; token: string; userName: string }) => void;
  onStopCollab: () => void;
  onClose: () => void;
}

function defaultRoomForFile(filePath: string): string {
  const clean = (filePath || "main.tex").replace(/[^a-zA-Z0-9._-]+/g, "-");
  return `paperforge-${clean}`;
}

function loadSavedName(): string {
  try {
    return window.localStorage.getItem("paperforge.collab.author") || "Coauthor";
  } catch {
    return "Coauthor";
  }
}

/**
 * Configures and monitors live Yjs WebSocket multi-cursor co-editing against a local or self-hosted sync server.
 */
export function LiveCollabModal({
  open,
  activeFile,
  activeSession,
  onStartCollab,
  onStopCollab,
  onClose,
}: LiveCollabModalProps) {
  const [serverUrl, setServerUrl] = useState(getDefaultSyncServerUrl);
  const [roomName, setRoomName] = useState(() => defaultRoomForFile(activeFile));
  const [token, setToken] = useState("");
  const [userName, setUserName] = useState(loadSavedName);

  if (!open) return null;

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    try {
      window.localStorage.setItem("paperforge.collab.author", userName.trim() || "Coauthor");
    } catch {
      // Ignore storage errors
    }
    onStartCollab({
      serverUrl: serverUrl.trim() || getDefaultSyncServerUrl(),
      roomName: roomName.trim() || defaultRoomForFile(activeFile),
      token: token.trim(),
      userName: userName.trim() || "Coauthor",
    });
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Real-Time Collaboration">
      <div className="modal-card ai-modal-card">
        <div className="modal-head-row">
          <div>
            <h3>Real-Time Co-Editing (Yjs + Sync Server)</h3>
            <p className="muted">
              Collaborate live on <code>{activeFile || "active file"}</code> with shared cursors and automatic CRDT
              conflict-free merging.
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>

        {activeSession ? (
          <div className="ai-test-box">
            <div className="visual-inspector-head">
              <strong>
                Session active: <code>{activeSession.roomName}</code> ({activeSession.status})
              </strong>
              <button type="button" className="btn btn-danger" onClick={onStopCollab}>
                Disconnect
              </button>
            </div>
            <div className="muted">Sync endpoint: <code>{activeSession.serverUrl}</code></div>
            {activeSession.error && <div className="notice-box notice-error">{activeSession.error}</div>}
            <div className="ai-preset-row">
              {activeSession.peers.map((peer) => (
                <span
                  key={peer.clientId}
                  className="git-change-chip"
                  style={{ borderColor: peer.color }}
                >
                  <span
                    className="ai-tab-dot ready"
                    style={{ backgroundColor: peer.color, display: "inline-block", marginRight: 6 }}
                  />
                  {peer.name}
                </span>
              ))}
            </div>
          </div>
        ) : (
          <form className="ai-edit-form" onSubmit={handleSubmit}>
            <div className="ai-config-grid">
              <div className="ai-field">
                <label htmlFor="yjs-user">Display name (cursor badge)</label>
                <input
                  id="yjs-user"
                  type="text"
                  className="folder-input"
                  value={userName}
                  onChange={(e) => setUserName(e.target.value)}
                  required
                />
              </div>
              <div className="ai-field">
                <label htmlFor="yjs-room">Room ID (share with coauthor)</label>
                <input
                  id="yjs-room"
                  type="text"
                  className="folder-input"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  placeholder={defaultRoomForFile(activeFile)}
                  required
                />
              </div>
            </div>

            <div className="ai-field">
              <label htmlFor="yjs-server">Yjs Sync Server URL (local or self-hosted `wss://`)</label>
              <input
                id="yjs-server"
                type="text"
                className="folder-input"
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                required
              />
            </div>

            <div className="ai-field">
              <label htmlFor="yjs-token">Room Auth Token (optional — required if server sets `SYNC_TOKEN`)</label>
              <input
                id="yjs-token"
                type="password"
                className="folder-input"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Optional bearer token"
                autoComplete="off"
              />
            </div>

            <div className="modal-actions">
              <button type="submit" className="btn btn-primary" disabled={!activeFile}>
                Start Live Sync
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
