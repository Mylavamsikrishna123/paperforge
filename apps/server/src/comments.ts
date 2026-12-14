import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { safeResolveInside } from "./security.ts";

export const COMMENTS_FILENAME = "paperforge.comments.json";

export interface CommentReply {
  id: string;
  author: string;
  body: string;
  createdAt: string;
}

export interface ProjectComment {
  id: string;
  file: string;
  line: number;
  author: string;
  body: string;
  createdAt: string;
  resolved: boolean;
  replies: CommentReply[];
}

export class CommentInputError extends Error {
  readonly status = 400;
}

async function commentsFilePath(projectRoot: string): Promise<string> {
  return safeResolveInside(projectRoot, COMMENTS_FILENAME);
}

/**
 * Loads project-stored review comments (`paperforge.comments.json`), merging arrays cleanly if empty/missing.
 */
export async function loadProjectComments(projectRoot: string): Promise<ProjectComment[]> {
  const filePath = await commentsFilePath(projectRoot);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed as ProjectComment[];
  } catch {
    return [];
  }
}

async function writeProjectComments(projectRoot: string, comments: ProjectComment[]): Promise<void> {
  const filePath = await commentsFilePath(projectRoot);
  await fs.writeFile(filePath, `${JSON.stringify(comments, null, 2)}\n`, "utf8");
}

export async function addProjectComment(
  projectRoot: string,
  input: { file: string; line: number; author: string; body: string }
): Promise<{ comment: ProjectComment; comments: ProjectComment[] }> {
  const file = input.file.replace(/\\/g, "/").trim();
  const body = input.body.trim();
  const author = input.author.trim() || "Coauthor";
  const line = Number.isFinite(input.line) && input.line >= 1 ? Math.floor(input.line) : 1;

  if (!file) throw new CommentInputError("Comment file path is required.");
  if (!body) throw new CommentInputError("Comment text must not be empty.");

  // Ensure commented target path cannot escape workspace
  await safeResolveInside(projectRoot, file);

  const comments = await loadProjectComments(projectRoot);
  const comment: ProjectComment = {
    id: crypto.randomUUID(),
    file,
    line,
    author,
    body,
    createdAt: new Date().toISOString(),
    resolved: false,
    replies: [],
  };
  comments.push(comment);
  await writeProjectComments(projectRoot, comments);
  return { comment, comments };
}

export async function replyToProjectComment(
  projectRoot: string,
  commentId: string,
  input: { author: string; body: string }
): Promise<ProjectComment[]> {
  const body = input.body.trim();
  const author = input.author.trim() || "Coauthor";
  if (!commentId) throw new CommentInputError("Comment id is required.");
  if (!body) throw new CommentInputError("Reply text must not be empty.");

  const comments = await loadProjectComments(projectRoot);
  const target = comments.find((c) => c.id === commentId);
  if (!target) throw new CommentInputError(`Comment not found: ${commentId}`);

  target.replies.push({
    id: crypto.randomUUID(),
    author,
    body,
    createdAt: new Date().toISOString(),
  });
  await writeProjectComments(projectRoot, comments);
  return comments;
}

export async function setProjectCommentResolved(
  projectRoot: string,
  commentId: string,
  resolved: boolean
): Promise<ProjectComment[]> {
  const comments = await loadProjectComments(projectRoot);
  const target = comments.find((c) => c.id === commentId);
  if (!target) throw new CommentInputError(`Comment not found: ${commentId}`);

  target.resolved = Boolean(resolved);
  await writeProjectComments(projectRoot, comments);
  return comments;
}

export async function deleteProjectComment(projectRoot: string, commentId: string): Promise<ProjectComment[]> {
  const comments = await loadProjectComments(projectRoot);
  const next = comments.filter((c) => c.id !== commentId);
  await writeProjectComments(projectRoot, next);
  return next;
}

/**
 * Resolves two conflicting JSON arrays of ProjectComment cleanly by unioning unique IDs.
 */
export function mergeCommentLists(ours: ProjectComment[], theirs: ProjectComment[]): ProjectComment[] {
  const byId = new Map<string, ProjectComment>();
  for (const c of [...ours, ...theirs]) {
    if (!c || typeof c.id !== "string") continue;
    const prev = byId.get(c.id);
    if (!prev) {
      byId.set(c.id, { ...c, replies: [...(c.replies || [])] });
    } else {
      const replyMap = new Map(prev.replies.map((r) => [r.id, r]));
      for (const r of c.replies || []) {
        if (r?.id && !replyMap.has(r.id)) replyMap.set(r.id, r);
      }
      byId.set(c.id, {
        ...prev,
        resolved: prev.resolved || c.resolved,
        replies: Array.from(replyMap.values()),
      });
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
