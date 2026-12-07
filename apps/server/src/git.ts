import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_HASH_RE = /^[0-9a-f]{7,40}$/i;
const MAX_DIFF_CHARS = 160_000;

const STARTER_GITIGNORE = [
  "# LaTeX build artifacts",
  "*.aux",
  "*.bbl",
  "*.blg",
  "*.fdb_latexmk",
  "*.fls",
  "*.log",
  "*.out",
  "*.pdf",
  "*.synctex.gz",
  "*.toc",
  ".DS_Store",
  "",
].join("\n");

export interface GitChangedFile {
  path: string;
  status: string;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  date: string;
}

export interface GitStatusReport {
  available: boolean;
  isRepo: boolean;
  branch: string | null;
  changedFiles: GitChangedFile[];
  commits: GitCommitInfo[];
}

export class GitInputError extends Error {
  readonly status = 400;
}

async function execGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync("git", args, {
    cwd,
    timeout: 10_000,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  });
}

async function isGitBinaryAvailable(): Promise<boolean> {
  try {
    await execFileAsync("git", ["--version"], { timeout: 4000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function ensureLocalGitIdentity(projectRoot: string): Promise<void> {
  for (const [key, fallback] of [
    ["user.name", "PaperForge Author"],
    ["user.email", "paperforge@local"],
  ] as const) {
    try {
      const { stdout } = await execGit(projectRoot, ["config", "--get", key]);
      if (stdout.trim()) continue;
    } catch {
      // Unset in repo/global config — set repo-local fallback
    }
    await execGit(projectRoot, ["config", "--local", key, fallback]);
  }
}

/**
 * Initializes a local Git repository with a clean LaTeX `.gitignore` if one does not already exist.
 */
export async function ensureProjectGitRepo(projectRoot: string): Promise<boolean> {
  if (!(await isGitBinaryAvailable())) return false;

  let hasGitDir = false;
  try {
    await fs.access(path.join(projectRoot, ".git"));
    hasGitDir = true;
  } catch {
    hasGitDir = false;
  }

  if (!hasGitDir) {
    try {
      await execGit(projectRoot, ["init", "-b", "main"]);
    } catch {
      await execGit(projectRoot, ["init"]);
    }
  }

  const gitignorePath = path.join(projectRoot, ".gitignore");
  try {
    await fs.access(gitignorePath);
  } catch {
    await fs.writeFile(gitignorePath, STARTER_GITIGNORE, "utf8");
  }

  await ensureLocalGitIdentity(projectRoot);
  return true;
}

/**
 * Reads working-tree changes and recent commit history for `projectRoot`.
 */
export async function getGitStatus(projectRoot: string, limit = 30): Promise<GitStatusReport> {
  if (!(await isGitBinaryAvailable())) {
    return { available: false, isRepo: false, branch: null, changedFiles: [], commits: [] };
  }

  try {
    const { stdout } = await execGit(projectRoot, ["rev-parse", "--is-inside-work-tree"]);
    if (stdout.trim() !== "true") {
      return { available: true, isRepo: false, branch: null, changedFiles: [], commits: [] };
    }
  } catch {
    return { available: true, isRepo: false, branch: null, changedFiles: [], commits: [] };
  }

  let branch: string | null = "main";
  try {
    const { stdout } = await execGit(projectRoot, ["symbolic-ref", "--short", "HEAD"]);
    branch = stdout.trim() || "main";
  } catch {
    try {
      const { stdout } = await execGit(projectRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
      branch = stdout.trim() || "HEAD";
    } catch {
      branch = "main";
    }
  }

  const { stdout: porcelain } = await execGit(projectRoot, ["status", "--porcelain=v1"]);
  const changedFiles: GitChangedFile[] = [];
  for (const line of porcelain.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2).trim() || "?";
    const filePath = line.slice(3).replace(/^"(.*)"$/, "$1");
    changedFiles.push({ path: filePath, status });
  }

  const commits: GitCommitInfo[] = [];
  try {
    const { stdout: logOut } = await execGit(projectRoot, [
      "log",
      "-n",
      String(limit),
      "--format=%H%x09%h%x09%s%x09%aI",
    ]);
    for (const line of logOut.split(/\r?\n/)) {
      if (!line) continue;
      const [hash, shortHash, message, date] = line.split("\t");
      if (hash && shortHash) {
        commits.push({ hash, shortHash, message: message || "(no message)", date: date || "" });
      }
    }
  } catch {
    // Unborn repository with 0 commits returns empty history
  }

  return { available: true, isRepo: true, branch, changedFiles, commits };
}

/**
 * Stages project files (respecting `.gitignore`) and creates a local Git commit.
 */
export async function commitProjectChanges(
  projectRoot: string,
  rawMessage: string
): Promise<{ committed: boolean; hash?: string; message: string; reason?: string }> {
  const message = rawMessage.trim();
  if (!message) {
    throw new GitInputError("Commit message must not be empty.");
  }

  const ready = await ensureProjectGitRepo(projectRoot);
  if (!ready) {
    throw new Error("Git binary is not installed on PATH.");
  }

  await execGit(projectRoot, ["add", "-A"]);
  const { stdout: staged } = await execGit(projectRoot, ["status", "--porcelain=v1"]);
  if (!staged.trim()) {
    return { committed: false, message, reason: "Working tree is clean — nothing to commit." };
  }

  await execGit(projectRoot, ["commit", "-m", message]);
  const { stdout: headHash } = await execGit(projectRoot, ["rev-parse", "HEAD"]);
  return { committed: true, hash: headHash.trim(), message };
}

/**
 * Returns the commit metadata and unified diff patch for a validated commit hash.
 */
export async function getCommitDiff(projectRoot: string, hash: string): Promise<string> {
  const cleanHash = hash.trim();
  if (!GIT_HASH_RE.test(cleanHash)) {
    throw new GitInputError(`Invalid Git commit hash: ${hash}`);
  }
  const { stdout } = await execGit(projectRoot, ["show", "--stat", "--patch", "--format=fuller", cleanHash]);
  return stdout.length > MAX_DIFF_CHARS ? `${stdout.slice(0, MAX_DIFF_CHARS)}\n\n... [diff truncated]` : stdout;
}

/**
 * Restores workspace tracked files to the snapshot at `hash` on the active branch without detaching HEAD.
 */
export async function restoreCommitVersion(projectRoot: string, hash: string): Promise<void> {
  const cleanHash = hash.trim();
  if (!GIT_HASH_RE.test(cleanHash)) {
    throw new GitInputError(`Invalid Git commit hash: ${hash}`);
  }

  await ensureLocalGitIdentity(projectRoot);
  const { stdout: targetTreeOut } = await execGit(projectRoot, ["ls-tree", "-r", "--name-only", cleanHash]);
  const targetFiles = new Set(targetTreeOut.split(/\r?\n/).filter(Boolean));
  if (targetFiles.size === 0) {
    throw new GitInputError(`Commit ${cleanHash} contains no files.`);
  }

  const { stdout: headFilesOut } = await execGit(projectRoot, ["ls-files"]);
  const extraFiles = headFilesOut
    .split(/\r?\n/)
    .filter((f) => f && !targetFiles.has(f));

  if (extraFiles.length > 0) {
    await execGit(projectRoot, ["rm", "-f", "--ignore-unmatch", "--", ...extraFiles]);
  }
  await execGit(projectRoot, ["checkout", cleanHash, "--", "."]);
}
