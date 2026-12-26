import path from "node:path";
import { createPaperForgeServer, ensureStarterProject } from "./server.ts";
import { attachYjsSyncServer } from "./yjsSync.ts";

const port = Number(process.env.PORT || 4311);
// Bind strictly to loopback unless explicitly running inside a container publishing only 127.0.0.1
const host = process.env.ALLOW_NON_LOOPBACK === "1" ? process.env.HOST || "0.0.0.0" : "127.0.0.1";
const projectRoot = path.resolve(process.env.WORKSPACE_DIR || path.join(process.cwd(), "workspace"));
const staticDir = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : undefined;
const templatesDir = process.env.TEMPLATES_DIR
  ? path.resolve(process.env.TEMPLATES_DIR)
  : path.resolve(import.meta.dirname, "../../../templates");

const confineWorkspace = process.env.ALLOW_NON_LOOPBACK === "1" || process.env.CONFINE_WORKSPACE === "1";

await ensureStarterProject(projectRoot);
const server = createPaperForgeServer({
  projectRoot,
  staticDir,
  templatesDir,
  allowedOpenRoots: confineWorkspace ? [projectRoot] : undefined,
});
attachYjsSyncServer(server, {
  pathPrefix: "/yjs",
  authToken: process.env.SYNC_TOKEN?.trim() || undefined,
});

server.listen(port, host, () => {
  console.log(`PaperForge server listening on http://${host}:${port} (workspace: ${projectRoot})`);
});
