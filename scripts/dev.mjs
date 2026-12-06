import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const root = process.cwd();
const require = createRequire(path.join(root, "apps/web/package.json"));
const vitePkg = require.resolve("vite/package.json");
const viteBin = path.join(path.dirname(vitePkg), "bin", "vite.js");

const serverProc = spawn(
  process.execPath,
  [path.join(root, "apps/server/src/index.ts")],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      WORKSPACE_DIR: process.env.WORKSPACE_DIR || path.join(root, "workspace"),
    },
  }
);

const webProc = spawn(process.execPath, [viteBin], {
  cwd: path.join(root, "apps/web"),
  stdio: "inherit",
});

const shutdown = (code = 0) => {
  if (!serverProc.killed) serverProc.kill();
  if (!webProc.killed) webProc.kill();
  process.exit(code);
};

serverProc.on("exit", (code) => {
  if (code && code !== 0) shutdown(code);
});
webProc.on("exit", (code) => {
  if (code && code !== 0) shutdown(code);
});

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
