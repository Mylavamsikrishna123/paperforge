import crypto from "node:crypto";
import http from "node:http";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import * as Y from "yjs";

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;

const MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;
const ROOM_NAME_RE = /^[a-zA-Z0-9._:/-]{1,120}$/;

export interface YjsSyncOptions {
  /** Base WebSocket path prefix when mounted on an HTTP server (default: `/yjs`). */
  pathPrefix?: string;
  /** Optional shared bearer/query token required to join rooms on public/lab hosts. */
  authToken?: string;
  /** Rejects non-loopback `Origin` headers unless explicitly allowlisted or `*`. */
  allowedOrigins?: string[] | "*";
  /** Maximum rooms kept in memory at once (DoS safeguard). */
  maxRooms?: number;
}

interface RoomState {
  name: string;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<WebSocket, Set<number>>;
  destroy: () => void;
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return new Uint8Array(data);
}

function sendFrame(ws: WebSocket, payload: Uint8Array): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(payload);
  }
}

function safeTokenEquals(expected: string, actual: string): boolean {
  if (!actual) return false;
  const a = crypto.createHash("sha256").update(expected, "utf8").digest();
  const b = crypto.createHash("sha256").update(actual, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

export function sanitizeRoomName(raw: string): string {
  const cleaned = decodeURIComponent(raw).replace(/^\/+|\/+$/g, "").trim();
  if (!cleaned || cleaned.includes("..") || !ROOM_NAME_RE.test(cleaned)) {
    throw new Error(`Invalid collaboration room identifier: "${raw}"`);
  }
  return cleaned;
}

function isOriginPermitted(originHeader: string | undefined, allowedOrigins: string[] | "*" | undefined): boolean {
  if (allowedOrigins === "*") return true;
  if (!originHeader) return true; // Non-browser / CLI / desktop clients
  if (Array.isArray(allowedOrigins) && allowedOrigins.includes(originHeader)) {
    return true;
  }
  try {
    const parsed = new URL(originHeader);
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function createRoom(name: string): RoomState {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const conns = new Map<WebSocket, Set<number>>();

  const updateHandler = (update: Uint8Array, origin: unknown) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_SYNC);
    syncProtocol.writeUpdate(enc, update);
    const frame = encoding.toUint8Array(enc);

    for (const conn of conns.keys()) {
      if (conn !== origin) {
        sendFrame(conn, frame);
      }
    }
  };

  const awarenessHandler = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ) => {
    const changedClients = added.concat(updated, removed);
    if (origin instanceof WebSocket && conns.has(origin)) {
      const controlled = conns.get(origin)!;
      for (const id of added) controlled.add(id);
      for (const id of removed) controlled.delete(id);
    }

    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      enc,
      awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients)
    );
    const frame = encoding.toUint8Array(enc);

    for (const conn of conns.keys()) {
      if (conn !== origin) {
        sendFrame(conn, frame);
      }
    }
  };

  doc.on("update", updateHandler);
  awareness.on("update", awarenessHandler);

  return {
    name,
    doc,
    awareness,
    conns,
    destroy: () => {
      doc.off("update", updateHandler);
      awareness.off("update", awarenessHandler);
      awareness.destroy();
      doc.destroy();
    },
  };
}

export interface AttachedYjsSync {
  wss: WebSocketServer;
  getRoomNames: () => string[];
  getPeerCount: (roomName: string) => number;
  close: () => Promise<void>;
}

/**
 * Attaches a multi-room Yjs CRDT + awareness WebSocket sync endpoint to an existing HTTP server.
 */
export function attachYjsSyncServer(
  httpServer: http.Server,
  options: YjsSyncOptions = {}
): AttachedYjsSync {
  const prefix = (options.pathPrefix ?? "/yjs").replace(/\/+$/, "") || "/yjs";
  const maxRooms = options.maxRooms ?? 200;
  const rooms = new Map<string, RoomState>();

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  function getOrCreateRoom(roomName: string): RoomState {
    let room = rooms.get(roomName);
    if (!room) {
      if (rooms.size >= maxRooms) {
        throw new Error("Maximum active collaboration room limit reached.");
      }
      room = createRoom(roomName);
      rooms.set(roomName, room);
    }
    return room;
  }

  function cleanupConn(room: RoomState, ws: WebSocket) {
    const controlled = room.conns.get(ws);
    if (controlled && controlled.size > 0) {
      awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(controlled), null);
    }
    room.conns.delete(ws);
    if (room.conns.size === 0) {
      room.destroy();
      rooms.delete(room.name);
    }
  }

  wss.on("connection", (ws: WebSocket, _req: http.IncomingMessage, roomName: string) => {
    const room = getOrCreateRoom(roomName);
    room.conns.set(ws, new Set());
    ws.binaryType = "arraybuffer";

    // Send initial Yjs sync step 1 + current peer awareness snapshot
    const syncEnc = encoding.createEncoder();
    encoding.writeVarUint(syncEnc, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(syncEnc, room.doc);
    sendFrame(ws, encoding.toUint8Array(syncEnc));

    const awarenessStates = room.awareness.getStates();
    if (awarenessStates.size > 0) {
      const awEnc = encoding.createEncoder();
      encoding.writeVarUint(awEnc, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        awEnc,
        awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(awarenessStates.keys()))
      );
      sendFrame(ws, encoding.toUint8Array(awEnc));
    }

    ws.on("message", (raw: RawData) => {
      try {
        const bytes = rawDataToUint8Array(raw);
        const dec = decoding.createDecoder(bytes);
        const msgType = decoding.readVarUint(dec);

        if (msgType === MESSAGE_SYNC) {
          const enc = encoding.createEncoder();
          encoding.writeVarUint(enc, MESSAGE_SYNC);
          syncProtocol.readSyncMessage(dec, enc, room.doc, ws);
          if (encoding.length(enc) > 1) {
            sendFrame(ws, encoding.toUint8Array(enc));
          }
        } else if (msgType === MESSAGE_AWARENESS) {
          const update = decoding.readVarUint8Array(dec);
          awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws);
        }
      } catch {
        // Ignore malformed client frames cleanly without crashing room
      }
    });

    ws.on("close", () => cleanupConn(room, ws));
    ws.on("error", () => cleanupConn(room, ws));
  });

  httpServer.on("upgrade", (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || "/", "http://127.0.0.1");
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) {
      return; // Leave unrelated upgrade paths intact
    }

    if (!isOriginPermitted(req.headers.origin, options.allowedOrigins)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    if (options.authToken) {
      const queryToken = url.searchParams.get("token") || "";
      const authHeader = req.headers.authorization || "";
      const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      if (!safeTokenEquals(options.authToken, queryToken) && !safeTokenEquals(options.authToken, bearerToken)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
    }

    let roomName: string;
    try {
      const rawRoom =
        url.pathname === prefix
          ? url.searchParams.get("room") || "default"
          : url.pathname.slice(prefix.length + 1);
      roomName = sanitizeRoomName(rawRoom);
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    if (!rooms.has(roomName) && rooms.size >= maxRooms) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, roomName);
    });
  });

  return {
    wss,
    getRoomNames: () => Array.from(rooms.keys()).sort(),
    getPeerCount: (roomName: string) => rooms.get(roomName)?.conns.size ?? 0,
    close: async () => {
      for (const ws of wss.clients) {
        ws.terminate();
      }
      for (const room of rooms.values()) {
        room.destroy();
      }
      rooms.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

/**
 * Standalone HTTP + WebSocket Yjs sync server for teams self-hosting real-time collaboration.
 */
export function createStandaloneSyncServer(options: YjsSyncOptions = {}): {
  server: http.Server;
  sync: AttachedYjsSync;
} {
  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      const body = JSON.stringify({ ok: true, rooms: sync.getRoomNames().length });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(body);
      return;
    }
    res.writeHead(404).end("PaperForge Yjs Sync Server");
  });

  const sync = attachYjsSyncServer(server, options);
  return { server, sync };
}
