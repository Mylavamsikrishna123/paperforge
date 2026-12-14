import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { createStandaloneSyncServer, sanitizeRoomName } from "../src/yjsSync.ts";
import { buildYjsWebSocketUrl, YjsRoomConnection } from "../../web/src/yjsClient.ts";

async function waitFor(condition: () => boolean, timeoutMs = 4000, label = "condition"): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("sanitizeRoomName and buildYjsWebSocketUrl block traversal and malformed room URLs", () => {
  assert.equal(sanitizeRoomName("/paper-main.tex/"), "paper-main.tex");
  assert.throws(() => sanitizeRoomName("../secret"), /Invalid/);
  assert.throws(() => buildYjsWebSocketUrl("http://127.0.0.1:4444/yjs", "room1"), /ws:\/\//);
  assert.equal(
    buildYjsWebSocketUrl("ws://127.0.0.1:4444/yjs/", "room-a", "tok123"),
    "ws://127.0.0.1:4444/yjs/room-a?token=tok123"
  );
});

test("Standalone Yjs sync server merges concurrent two-cursor edits with zero data loss and syncs awareness", async () => {
  const { server, sync } = createStandaloneSyncServer({
    pathPrefix: "/yjs",
    authToken: "lab-secret",
    allowedOrigins: ["http://localhost:5173"],
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert(addr && typeof addr === "object");
  const baseHttp = `http://127.0.0.1:${addr.port}`;
  const baseWs = `ws://127.0.0.1:${addr.port}/yjs`;

  let alice: YjsRoomConnection | null = null;
  let bob: YjsRoomConnection | null = null;

  try {
    // Health endpoint check
    const healthRes = await fetch(`${baseHttp}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, rooms: 0 });

    // Security checks: unauthorized token (401) and non-allowlisted Origin (403) rejected
    await assert.rejects(
      () =>
        new Promise((_resolve, reject) => {
          const badWs = new WebSocket(`${baseWs}/test-room`);
          badWs.on("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
          badWs.on("error", reject);
        }),
      /HTTP 401/
    );

    await assert.rejects(
      () =>
        new Promise((_resolve, reject) => {
          const evilWs = new WebSocket(`${baseWs}/test-room?token=lab-secret`, {
            headers: { origin: "https://evil.example.com" },
          });
          evilWs.on("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
          evilWs.on("error", reject);
        }),
      /HTTP 403/
    );

    // 1. Alice joins first and seeds the shared paper text without duplication
    const initialDoc = "\\section{Intro}\nShared draft line.";
    alice = new YjsRoomConnection({
      serverUrl: baseWs,
      roomName: "paper-main",
      token: "lab-secret",
      initialText: initialDoc,
      user: { name: "Alice", color: "#0284c7" },
      WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
    });
    await waitFor(() => alice!.isSynced, 4000, "alice synced");
    assert.equal(alice.ytext.toString(), initialDoc);

    // 2. Bob joins second (even with a different initial buffer) and does NOT overwrite or double-seed Alice's doc
    bob = new YjsRoomConnection({
      serverUrl: baseWs,
      roomName: "paper-main",
      token: "lab-secret",
      initialText: "STALE_UNINITIALIZED_BUFFER",
      user: { name: "Bob", color: "#16a34a" },
      WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
    });
    await waitFor(() => bob!.isSynced && bob!.ytext.toString() === initialDoc, 4000, "bob synced cleanly");
    assert.equal(sync.getPeerCount("paper-main"), 2);

    // Verify awareness propagation of peer cursors/names
    await waitFor(() => alice!.getPeers().length === 2, 4000, "alice sees bob awareness");

    // 3. Concurrent simultaneous edits on Alice and Bob without locks
    alice.doc.transact(() => {
      alice!.ytext.insert(0, "% Header by Alice\n");
    });
    bob.doc.transact(() => {
      bob!.ytext.insert(bob!.ytext.length, "\nFooter by Bob.");
    });

    await waitFor(
      () =>
        alice!.ytext.toString().includes("% Header by Alice") &&
        alice!.ytext.toString().includes("Footer by Bob.") &&
        bob!.ytext.toString() === alice!.ytext.toString(),
      4000,
      "both peers converged with zero data loss"
    );

    assert.equal(
      alice.ytext.toString(),
      "% Header by Alice\n\\section{Intro}\nShared draft line.\nFooter by Bob."
    );
    assert.equal(bob.ytext.toString(), alice.ytext.toString());

    // 4. Disconnecting Bob updates room awareness & peer count cleanly
    bob.destroy();
    bob = null;
    await waitFor(() => sync.getPeerCount("paper-main") === 1, 4000, "bob removed cleanly");
    alice.destroy();
    alice = null;
    await waitFor(() => sync.getRoomNames().length === 0, 4000, "empty room cleaned up");
  } finally {
    alice?.destroy();
    bob?.destroy();
    await sync.close();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }
});
