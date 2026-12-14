import { createStandaloneSyncServer } from "./yjsSync.ts";

const port = Number(process.env.SYNC_PORT || 4444);
const host = process.env.ALLOW_NON_LOOPBACK === "1" ? process.env.SYNC_HOST || "0.0.0.0" : "127.0.0.1";
const authToken = process.env.SYNC_TOKEN?.trim() || undefined;
const allowedOriginsEnv = process.env.SYNC_ALLOWED_ORIGINS?.trim();
const allowedOrigins =
  allowedOriginsEnv === "*"
    ? "*"
    : allowedOriginsEnv
      ? allowedOriginsEnv.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined;

const { server } = createStandaloneSyncServer({
  pathPrefix: "/yjs",
  authToken,
  allowedOrigins,
});

server.listen(port, host, () => {
  console.log(
    `PaperForge Yjs sync server listening on ws://${host}:${port}/yjs (authToken: ${authToken ? "enabled" : "disabled"})`
  );
});
