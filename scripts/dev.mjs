import { spawn } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const serverProc = spawn(
  process.execPath,
  ["--experimental-strip-types", path.join(root, "apps/server/src/index.ts")],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      WORKSPACE_DIR: process.env.WORKSPACE_DIR || path.join(root, "workspace"),
    },
  }
);

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const webProc = spawn(npmCmd, ["run", "dev", "--workspace=apps/web"], {
  cwd: root,
  stdio: "inherit",
});

const shutdown = () => {
  serverProc.kill();
  webProc.kill();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
