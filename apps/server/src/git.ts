import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { COMMENTS_FILENAME, mergeCommentLists, type ProjectComment } from "./comments.ts";
import { safeResolveInside } from "./security.ts";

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
  remoteUrl: string | null;
  ahead: number;
  behind: number;
  conflictedFiles: string[];
  changedFiles: GitChangedFile[];
  commits: GitCommitInfo[];
}

export interface ConflictBlock {
  index: number;
  oursLabel: string;
  theirsLabel: string;
  ours: string;
  theirs: string;
}

export type ConflictChoice = "ours" | "theirs" | "both";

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
    return {
      available: false,
      isRepo: false,
      branch: null,
      remoteUrl: null,
      ahead: 0,
      behind: 0,
      conflictedFiles: [],
      changedFiles: [],
      commits: [],
    };
  }

  try {
    const { stdout } = await execGit(projectRoot, ["rev-parse", "--is-inside-work-tree"]);
    if (stdout.trim() !== "true") {
      return {
        available: true,
        isRepo: false,
        branch: null,
        remoteUrl: null,
        ahead: 0,
        behind: 0,
        conflictedFiles: [],
        changedFiles: [],
        commits: [],
      };
    }
  } catch {
    return {
      available: true,
      isRepo: false,
      branch: null,
      remoteUrl: null,
      ahead: 0,
      behind: 0,
      conflictedFiles: [],
      changedFiles: [],
      commits: [],
    };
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

  let remoteUrl: string | null = null;
  try {
    const { stdout: rOut } = await execGit(projectRoot, ["remote", "get-url", "origin"]);
    remoteUrl = rOut.trim() || null;
  } catch {
    remoteUrl = null;
  }

  let ahead = 0;
  let behind = 0;
  if (remoteUrl && branch && branch !== "HEAD") {
    try {
      const { stdout: abOut } = await execGit(projectRoot, [
        "rev-list",
        "--left-right",
        "--count",
        `HEAD...origin/${branch}`,
      ]);
      const parts = abOut.trim().split(/\s+/);
      ahead = Number(parts[0] || 0) || 0;
      behind = Number(parts[1] || 0) || 0;
    } catch {
      // Upstream branch may not exist yet
    }
  }

  const conflictedSet = new Set<string>();
  try {
    const { stdout: confOut } = await execGit(projectRoot, ["diff", "--name-only", "--diff-filter=U"]);
    for (const f of confOut.split(/\r?\n/)) {
      const clean = f.trim();
      if (clean) conflictedSet.add(clean);
    }
  } catch {
    // Empty repo before first commit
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

  return {
    available: true,
    isRepo: true,
    branch,
    remoteUrl,
    ahead,
    behind,
    conflictedFiles: Array.from(conflictedSet).sort(),
    changedFiles,
    commits,
  };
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

function validateRemoteUrl(rawUrl: string): string {
  const url = rawUrl.trim();
  if (!url) throw new GitInputError("Remote URL or local bare repo path must not be empty.");
  if (url.startsWith("-")) throw new GitInputError("Invalid Git remote URL.");
  return url;
}

/**
 * Sets or updates the `origin` Git remote for async collaborator sharing.
 */
export async function configureGitRemote(projectRoot: string, rawUrl: string): Promise<void> {
  const url = validateRemoteUrl(rawUrl);
  const ready = await ensureProjectGitRepo(projectRoot);
  if (!ready) throw new Error("Git binary is not installed on PATH.");

  try {
    await execGit(projectRoot, ["remote", "get-url", "origin"]);
    await execGit(projectRoot, ["remote", "set-url", "origin", "--", url]);
  } catch {
    await execGit(projectRoot, ["remote", "add", "origin", "--", url]);
  }
}

/**
 * Parses `<<<<<<< ... ======= ... >>>>>>>` Git merge conflict sections in a file.
 */
export function parseConflictBlocks(fileContent: string): ConflictBlock[] {
  const blocks: ConflictBlock[] = [];
  const re = /<<<<<<<([^\r\n]*)\r?\n([\s\S]*?)=======\r?\n([\s\S]*?)>>>>>>>([^\r\n]*)/g;
  let m: RegExpExecArray | null;
  let index = 0;
  while ((m = re.exec(fileContent)) !== null) {
    blocks.push({
      index: index++,
      oursLabel: m[1].trim() || "Current (Mine)",
      theirsLabel: m[4].trim() || "Incoming (Collaborator)",
      ours: m[2].replace(/\r?\n$/, ""),
      theirs: m[3].replace(/\r?\n$/, ""),
    });
  }
  return blocks;
}

/**
 * Replaces each conflict block with the collaborator's selected resolution (`ours` | `theirs` | `both`).
 */
export function applyConflictChoices(fileContent: string, choices: ConflictChoice[]): string {
  const re = /<<<<<<<([^\r\n]*)\r?\n([\s\S]*?)=======\r?\n([\s\S]*?)>>>>>>>([^\r\n]*)/g;
  let idx = 0;
  return fileContent.replace(re, (_full, _oursLbl, oursBody: string, theirsBody: string) => {
    const choice = choices[idx++] ?? "ours";
    const o = oursBody.replace(/\r?\n$/, "");
    const t = theirsBody.replace(/\r?\n$/, "");
    if (choice === "ours") return o;
    if (choice === "theirs") return t;
    return o && t ? `${o}\n${t}` : o || t;
  });
}

/**
 * Fetches and merges `origin/<branch>`. Automatically unions `paperforge.comments.json` if it conflicts,
 * and surfaces any remaining conflicted files for guided resolution.
 */
export async function pullAndMergeRemote(projectRoot: string): Promise<{
  ok: boolean;
  conflicts: string[];
  summary: string;
}> {
  await ensureLocalGitIdentity(projectRoot);
  const statusBefore = await getGitStatus(projectRoot);
  if (!statusBefore.remoteUrl) {
    throw new GitInputError("Configure an 'origin' Git remote first before pulling.");
  }
  const branch = statusBefore.branch && statusBefore.branch !== "HEAD" ? statusBefore.branch : "main";

  await execGit(projectRoot, ["fetch", "origin"]);
  // Verify remote branch exists
  try {
    await execGit(projectRoot, ["rev-parse", "--verify", `origin/${branch}`]);
  } catch {
    return { ok: true, conflicts: [], summary: `Remote branch origin/${branch} has no commits yet.` };
  }

  try {
    const { stdout } = await execGit(projectRoot, ["merge", "--no-edit", `origin/${branch}`]);
    return { ok: true, conflicts: [], summary: stdout.trim() || `Merged origin/${branch} cleanly.` };
  } catch {
    // Check for merge conflicts
    const { stdout: confOut } = await execGit(projectRoot, ["diff", "--name-only", "--diff-filter=U"]);
    const conflicted = confOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (conflicted.length === 0) {
      throw new GitInputError("Git pull/merge failed (commit or stash local changes before merging).");
    }

    // Automatically union paperforge.comments.json conflicts cleanly by comment ID
    if (conflicted.includes(COMMENTS_FILENAME)) {
      try {
        const [{ stdout: oursRaw }, { stdout: theirsRaw }] = await Promise.all([
          execGit(projectRoot, ["show", `:2:${COMMENTS_FILENAME}`]),
          execGit(projectRoot, ["show", `:3:${COMMENTS_FILENAME}`]),
        ]);
        const merged = mergeCommentLists(
          JSON.parse(oursRaw) as ProjectComment[],
          JSON.parse(theirsRaw) as ProjectComment[]
        );
        const absComments = await safeResolveInside(projectRoot, COMMENTS_FILENAME);
        await fs.writeFile(absComments, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
        await execGit(projectRoot, ["add", "--", COMMENTS_FILENAME]);
      } catch {
        // Leave for manual resolution if comments file wasn't valid JSON
      }
    }

    const { stdout: remOut } = await execGit(projectRoot, ["diff", "--name-only", "--diff-filter=U"]);
    const remaining = remOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (remaining.length === 0) {
      await execGit(projectRoot, ["commit", "--no-edit"]);
      return { ok: true, conflicts: [], summary: `Merged origin/${branch} (auto-merged project comments).` };
    }

    return {
      ok: false,
      conflicts: remaining,
      summary: `${remaining.length} file conflict(s) require resolution before completing merge.`,
    };
  }
}

export async function getConflictedFileDetails(
  projectRoot: string,
  relPath: string
): Promise<{ path: string; content: string; blocks: ConflictBlock[] }> {
  const abs = await safeResolveInside(projectRoot, relPath);
  const content = await fs.readFile(abs, "utf8");
  return {
    path: relPath,
    content,
    blocks: parseConflictBlocks(content),
  };
}

export async function resolveConflictedFile(
  projectRoot: string,
  relPath: string,
  input: { choices?: ConflictChoice[]; resolvedContent?: string }
): Promise<GitStatusReport> {
  const abs = await safeResolveInside(projectRoot, relPath);
  let nextText: string;
  if (typeof input.resolvedContent === "string") {
    nextText = input.resolvedContent;
  } else {
    const current = await fs.readFile(abs, "utf8");
    nextText = applyConflictChoices(current, input.choices ?? []);
  }
  await fs.writeFile(abs, nextText, "utf8");
  await execGit(projectRoot, ["add", "--", relPath]);
  return getGitStatus(projectRoot);
}

/**
 * Pushes local branch commits to `origin`. Rejects safely with a clear prompt if behind remote.
 */
export async function pushGitBranch(projectRoot: string): Promise<{ ok: boolean; branch: string; summary: string }> {
  const status = await getGitStatus(projectRoot);
  if (!status.remoteUrl) {
    throw new GitInputError("Configure an 'origin' Git remote first before pushing.");
  }
  if (status.conflictedFiles.length > 0) {
    throw new GitInputError("Resolve merge conflicts before pushing.");
  }
  const branch = status.branch && status.branch !== "HEAD" ? status.branch : "main";
  try {
    await execGit(projectRoot, ["push", "-u", "origin", branch]);
    return { ok: true, branch, summary: `Pushed ${branch} to origin.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/rejected|non-fast-forward|fetch first/i.test(msg)) {
      throw new GitInputError("Remote has newer commits — click 'Pull & Merge' first to sync collaborator changes.");
    }
    throw new GitInputError(`Git push failed: ${msg}`);
  }
}
