import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const serverEntry = path.join(root, "apps/server/dist/index.js");
const staticDir = path.join(root, "apps/web/dist");

if (!fs.existsSync(serverEntry) || !fs.existsSync(staticDir)) {
  console.error("Production build artifacts missing. Run `npm run build` first.");
  process.exit(1);
}

const proc = spawn(process.execPath, [serverEntry], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    WORKSPACE_DIR: process.env.WORKSPACE_DIR || path.join(root, "workspace"),
    STATIC_DIR: process.env.STATIC_DIR || staticDir,
    TEMPLATES_DIR: process.env.TEMPLATES_DIR || path.join(root, "templates"),
  },
});

proc.on("exit", (code) => {
  process.exit(code ?? 0);
});
