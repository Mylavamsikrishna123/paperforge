import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const LOCAL_SEED_ORIGIN = "paperforge-initial-seed";

export interface CollabUser {
  name: string;
  color: string;
}

export interface CollabPeer {
  clientId: number;
  name: string;
  color: string;
}

export type CollabConnectionStatus = "connecting" | "connected" | "synced" | "disconnected";

export interface YjsRoomOptions {
  serverUrl: string;
  roomName: string;
  token?: string;
  initialText: string;
  user: CollabUser;
  WebSocketImpl?: typeof WebSocket;
  onStatusChange?: (status: CollabConnectionStatus) => void;
  onPeersChange?: (peers: CollabPeer[]) => void;
  onSynced?: () => void;
  onError?: (message: string) => void;
}

export const COLLAB_COLORS = ["#0284c7", "#16a34a", "#d97706", "#9333ea", "#dc2626", "#0d9488"];

export function pickCollabColor(seedName: string): string {
  let hash = 0;
  for (let i = 0; i < seedName.length; i++) {
    hash = (hash * 31 + seedName.charCodeAt(i)) >>> 0;
  }
  return COLLAB_COLORS[hash % COLLAB_COLORS.length];
}

export function buildYjsWebSocketUrl(serverUrl: string, roomName: string, token?: string): string {
  const base = serverUrl.trim().replace(/\/+$/, "");
  if (!/^wss?:\/\//i.test(base)) {
    throw new Error("Sync server URL must start with ws:// or wss://");
  }
  const cleanRoom = roomName.trim().replace(/^\/+|\/+$/g, "");
  if (!cleanRoom || cleanRoom.includes("..")) {
    throw new Error("Room name must not be empty or contain '..'");
  }
  const url = `${base}/${encodeURIComponent(cleanRoom)}`;
  if (token && token.trim()) {
    return `${url}?token=${encodeURIComponent(token.trim())}`;
  }
  return url;
}

export function getDefaultSyncServerUrl(): string {
  if (typeof window === "undefined" || !window.location) {
    return "ws://127.0.0.1:4311/yjs";
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/yjs`;
}

/**
 * Lightweight browser & Node compatible Yjs CRDT + awareness WebSocket room client.
 */
export class YjsRoomConnection {
  readonly doc: Y.Doc;
  readonly ytext: Y.Text;
  readonly undoManager: Y.UndoManager;
  readonly awareness: awarenessProtocol.Awareness;
  readonly roomName: string;

  private readonly meta: Y.Map<unknown>;
  private readonly ws: WebSocket;
  private readonly initialText: string;
  private readonly callbacks: Pick<YjsRoomOptions, "onStatusChange" | "onPeersChange" | "onSynced" | "onError">;
  private synced = false;
  private destroyed = false;

  constructor(options: YjsRoomOptions) {
    this.doc = new Y.Doc();
    this.ytext = this.doc.getText("codemirror");
    this.meta = this.doc.getMap("paperforge-meta");
    this.undoManager = new Y.UndoManager(this.ytext);
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.roomName = options.roomName.trim();
    this.initialText = options.initialText;
    this.callbacks = {
      onStatusChange: options.onStatusChange,
      onPeersChange: options.onPeersChange,
      onSynced: options.onSynced,
      onError: options.onError,
    };

    const fullUrl = buildYjsWebSocketUrl(options.serverUrl, options.roomName, options.token);
    const WsCtor = options.WebSocketImpl ?? WebSocket;
    this.ws = new WsCtor(fullUrl);
    this.ws.binaryType = "arraybuffer";

    this.awareness.setLocalStateField("user", {
      name: options.user.name.trim() || "Coauthor",
      color: options.user.color,
      colorLight: `${options.user.color}33`,
    });

    this.doc.on("update", this.handleDocUpdate);
    this.awareness.on("update", this.handleAwarenessUpdate);

    this.callbacks.onStatusChange?.("connecting");

    this.ws.addEventListener("open", () => {
      if (this.destroyed) return;
      this.callbacks.onStatusChange?.("connected");

      // Initiate sync step 1 & broadcast local cursor awareness
      const syncEnc = encoding.createEncoder();
      encoding.writeVarUint(syncEnc, MESSAGE_SYNC);
      syncProtocol.writeSyncStep1(syncEnc, this.doc);
      this.sendRaw(encoding.toUint8Array(syncEnc));

      const awEnc = encoding.createEncoder();
      encoding.writeVarUint(awEnc, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awEnc,
        awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID])
      );
      this.sendRaw(encoding.toUint8Array(awEnc));
    });

    this.ws.addEventListener("message", (event: MessageEvent) => {
      if (this.destroyed) return;
      const raw = event.data;
      let bytes: Uint8Array;
      if (raw instanceof ArrayBuffer) {
        bytes = new Uint8Array(raw);
      } else if (ArrayBuffer.isView(raw)) {
        bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      } else {
        return;
      }

      const dec = decoding.createDecoder(bytes);
      const msgType = decoding.readVarUint(dec);

      if (msgType === MESSAGE_SYNC) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MESSAGE_SYNC);
        const syncMsgType = syncProtocol.readSyncMessage(dec, enc, this.doc, this);
        if (encoding.length(enc) > 1) {
          this.sendRaw(encoding.toUint8Array(enc));
        }
        if (syncMsgType === syncProtocol.messageYjsSyncStep2 && !this.synced) {
          this.synced = true;
          this.doc.transact(() => {
            if (!this.meta.get("initialized")) {
              this.meta.set("initialized", true);
              if (this.ytext.length === 0 && this.initialText.length > 0) {
                this.ytext.insert(0, this.initialText);
              }
            }
          }, LOCAL_SEED_ORIGIN);
          this.callbacks.onStatusChange?.("synced");
          this.callbacks.onSynced?.();
        }
      } else if (msgType === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(dec), this);
      }
    });

    this.ws.addEventListener("close", () => {
      if (!this.destroyed) {
        this.callbacks.onStatusChange?.("disconnected");
      }
    });

    this.ws.addEventListener("error", () => {
      if (!this.destroyed) {
        this.callbacks.onError?.("Could not connect to Yjs sync server.");
      }
    });
  }

  get isSynced(): boolean {
    return this.synced;
  }

  getPeers(): CollabPeer[] {
    const list: CollabPeer[] = [];
    for (const [clientId, state] of this.awareness.getStates().entries()) {
      const user = (state as { user?: { name?: string; color?: string } })?.user;
      if (user?.name) {
        list.push({
          clientId,
          name: user.name,
          color: user.color || "#0284c7",
        });
      }
    }
    return list;
  }

  private sendRaw(payload: Uint8Array): void {
    if (this.ws.readyState === 1 /* OPEN */) {
      this.ws.send(payload);
    }
  }

  private handleDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (this.destroyed || origin === this) return;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.sendRaw(encoding.toUint8Array(enc));
  };

  private handleAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    this.callbacks.onPeersChange?.(this.getPeers());
    if (this.destroyed || origin === this) return;
    const changed = added.concat(updated, removed);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
    this.sendRaw(encoding.toUint8Array(enc));
  };

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.doc.off("update", this.handleDocUpdate);
    this.awareness.off("update", this.handleAwarenessUpdate);
    try {
      awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], "disconnect");
      if (this.ws.readyState === 0 || this.ws.readyState === 1) {
        this.ws.close();
      }
    } catch {
      // Ignore socket close races
    }
    this.awareness.destroy();
    this.undoManager.destroy();
    this.doc.destroy();
  }
}
