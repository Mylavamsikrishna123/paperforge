import path from "node:path";
import { createPaperForgeServer, ensureStarterProject } from "./server.ts";

const port = Number(process.env.PORT || 4311);
const host = process.env.HOST || "127.0.0.1";
const projectRoot = path.resolve(process.env.WORKSPACE_DIR || path.join(process.cwd(), "workspace"));
const staticDir = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : undefined;

await ensureStarterProject(projectRoot);
const server = createPaperForgeServer({ projectRoot, staticDir });

server.listen(port, host, () => {
  console.log(`PaperForge server listening on http://${host}:${port} (workspace: ${projectRoot})`);
});
