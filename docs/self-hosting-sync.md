# Self-Hosting the PaperForge Yjs Sync Server

PaperForge works offline and single-user by default (loopback `127.0.0.1` only). When you want **live multi-cursor co-editing** across separate machines, you can self-host the small standalone Yjs sync server without exposing your local TeX compilation environment.

## Quick Start

```bash
npm run build --workspace=apps/server
ALLOW_NON_LOOPBACK=1 \
  SYNC_HOST=127.0.0.1 \
  SYNC_PORT=4444 \
  SYNC_TOKEN="$(openssl rand -hex 24)" \
  SYNC_ALLOWED_ORIGINS="http://localhost:5173,https://editor.yourlab.org" \
  npm run sync-server --workspace=apps/server
```

Wait for health check:

```bash
curl http://127.0.0.1:4444/health
# {"ok":true,"rooms":0}
```

## Connecting Collaborators in PaperForge

1. Open PaperForge -> click **Live Sync** in the toolbar.
2. Enter:
   - **Sync server URL:** e.g. `wss://sync.yourlab.org/yjs` (or `ws://127.0.0.1:4311/yjs` for same-machine testing)
   - **Room ID:** share any room name (e.g. `ieee-paper-main`) with coauthors
   - **Room token:** matching `SYNC_TOKEN` if enabled on your server
3. Click **Start Live Sync**. Remote cursors appear in real time inside the CodeMirror editor.

## Security Model Notes

- **Token gate (`SYNC_TOKEN`):** Required on WebSocket upgrade (`?token=...` or `Authorization: Bearer ...`). Unauthenticated connections receive `401 Unauthorized`.
- **Origin enforcement (`SYNC_ALLOWED_ORIGINS`):** Rejects non-loopback `Origin` headers with `403 Forbidden` unless explicitly allowlisted.
- **No filesystem access in standalone sync mode:** `syncServerCli` holds only ephemeral CRDT room state (`Y.Doc` + awareness) in memory — your local `.tex` files stay on each collaborator's machine and save/compile locally.
- **TLS termination:** Always place Caddy/Nginx with `wss://` in front of port `4444` when exposing beyond your LAN.
