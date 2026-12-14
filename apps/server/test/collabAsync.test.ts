import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { mergeCommentLists, type ProjectComment } from "../src/comments.ts";
import { applyConflictChoices, parseConflictBlocks } from "../src/git.ts";
import { createPaperForgeServer, ensureStarterProject } from "../src/server.ts";

const execFileAsync = promisify(execFile);

async function withServer(projectRoot: string, fn: (base: string) => Promise<void>) {
  const srv = createPaperForgeServer({ projectRoot });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  assert(addr && typeof addr === "object");
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => srv.close((e) => (e ? reject(e) : resolve())));
  }
}

test("parseConflictBlocks and applyConflictChoices resolve ours, theirs, and both choices", () => {
  const conflicted = [
    "\\section{Results}",
    "<<<<<<< HEAD",
    "Alice latency is 12ms.",
    "=======",
    "Bob latency is 11ms.",
    ">>>>>>> origin/main",
    "End.",
  ].join("\n");

  const blocks = parseConflictBlocks(conflicted);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].ours, "Alice latency is 12ms.");
  assert.equal(blocks[0].theirs, "Bob latency is 11ms.");

  assert.equal(
    applyConflictChoices(conflicted, ["both"]),
    "\\section{Results}\nAlice latency is 12ms.\nBob latency is 11ms.\nEnd."
  );
  assert.equal(
    applyConflictChoices(conflicted, ["theirs"]),
    "\\section{Results}\nBob latency is 11ms.\nEnd."
  );
});

test("mergeCommentLists unions comments and replies across diverging collaborators", () => {
  const c1: ProjectComment = {
    id: "c1",
    file: "main.tex",
    line: 10,
    author: "Alice",
    body: "Clarify setup",
    createdAt: "2026-12-14T08:00:00Z",
    resolved: false,
    replies: [{ id: "r1", author: "Bob", body: "Done", createdAt: "2026-12-14T08:05:00Z" }],
  };
  const c1Resolved: ProjectComment = { ...c1, resolved: true, replies: [] };
  const c2: ProjectComment = {
    id: "c2",
    file: "main.tex",
    line: 25,
    author: "Bob",
    body: "Check citation",
    createdAt: "2026-12-14T08:10:00Z",
    resolved: false,
    replies: [],
  };

  const merged = mergeCommentLists([c1], [c1Resolved, c2]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, "c1");
  assert.equal(merged[0].resolved, true);
  assert.equal(merged[0].replies.length, 1);
  assert.equal(merged[1].id, "c2");
});

test("Two collaborators share paper, sync comments, and resolve merge conflicts cleanly via PaperForge Git APIs", async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pf-async-collab-"));
  const bareDir = path.join(tmpRoot, "shared.git");
  const aliceDir = path.join(tmpRoot, "alice");
  const bobDir = path.join(tmpRoot, "bob");

  try {
    await execFileAsync("git", ["init", "--bare", bareDir], { windowsHide: true });
    try {
      await execFileAsync("git", ["--git-dir", bareDir, "symbolic-ref", "HEAD", "refs/heads/main"], { windowsHide: true });
    } catch {
      // Older Git versions default cleanly on first push
    }

    await ensureStarterProject(aliceDir);
    await fs.writeFile(
      path.join(aliceDir, "main.tex"),
      "\\documentclass{article}\n\\begin{document}\nLine one.\nLine shared.\n\\end{document}\n",
      "utf8"
    );

    // 1. Alice initializes repo, sets remote, adds a comment, commits & pushes
    await withServer(aliceDir, async (aliceUrl) => {
      const badRemote = await fetch(`${aliceUrl}/api/git/remote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: "--upload-pack=evil" }),
      });
      assert.equal(badRemote.status, 400);

      const remRes = await fetch(`${aliceUrl}/api/git/remote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: bareDir }),
      });
      assert.equal(remRes.status, 200);

      await fetch(`${aliceUrl}/api/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: "main.tex", line: 3, author: "Alice", body: "Initial check" }),
      });

      const c1 = await fetch(`${aliceUrl}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Initial shared draft" }),
      });
      assert.equal(c1.status, 200);

      const push1 = await fetch(`${aliceUrl}/api/git/push`, { method: "POST" });
      assert.equal(push1.status, 200);
    });

    // 2. Bob clones / pulls and edits the same line + adds his own comment, commits & pushes
    await execFileAsync("git", ["clone", bareDir, bobDir], { windowsHide: true });
    await withServer(bobDir, async (bobUrl) => {
      const commentsRes = await fetch(`${bobUrl}/api/comments`);
      const bobComments = (await commentsRes.json()) as { comments: ProjectComment[] };
      assert.equal(bobComments.comments.length, 1);
      assert.equal(bobComments.comments[0].author, "Alice");

      await fetch(`${bobUrl}/api/project/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "main.tex",
          content: "\\documentclass{article}\n\\begin{document}\nLine one.\nBob revision.\n\\end{document}\n",
        }),
      });
      await fetch(`${bobUrl}/api/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: "main.tex", line: 4, author: "Bob", body: "Updated line 4" }),
      });

      await fetch(`${bobUrl}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Bob updates line 4" }),
      });
      const pushBob = await fetch(`${bobUrl}/api/git/push`, { method: "POST" });
      assert.equal(pushBob.status, 200);
    });

    // 3. Alice makes a conflicting edit on line 4 + adds her own comment, pulls, auto-merges comments, and resolves main.tex conflict cleanly
    await withServer(aliceDir, async (aliceUrl) => {
      await fetch(`${aliceUrl}/api/project/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: "main.tex",
          content: "\\documentclass{article}\n\\begin{document}\nLine one.\nAlice revision.\n\\end{document}\n",
        }),
      });
      await fetch(`${aliceUrl}/api/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: "main.tex", line: 3, author: "Alice", body: "Second note" }),
      });
      await fetch(`${aliceUrl}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Alice updates line 4" }),
      });

      const pullRes = await fetch(`${aliceUrl}/api/git/pull`, { method: "POST" });
      assert.equal(pullRes.status, 409);
      const pullJson = (await pullRes.json()) as { ok: boolean; conflicts: string[] };
      assert.equal(pullJson.ok, false);
      // paperforge.comments.json auto-merged cleanly while main.tex surfaces guided conflict
      assert.deepEqual(pullJson.conflicts, ["main.tex"]);

      const conflictDetailsRes = await fetch(`${aliceUrl}/api/git/conflicts?path=main.tex`);
      assert.equal(conflictDetailsRes.status, 200);
      const conflictDetails = (await conflictDetailsRes.json()) as { blocks: Array<{ ours: string; theirs: string }> };
      assert.equal(conflictDetails.blocks.length, 1);

      const resolveRes = await fetch(`${aliceUrl}/api/git/resolve-conflict`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: "main.tex", choices: ["both"] }),
      });
      assert.equal(resolveRes.status, 200);
      const resolvedStatus = (await resolveRes.json()) as { status: { conflictedFiles: string[] } };
      assert.deepEqual(resolvedStatus.status.conflictedFiles, []);

      const mergeCommit = await fetch(`${aliceUrl}/api/git/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Merge Bob & Alice revisions" }),
      });
      assert.equal(mergeCommit.status, 200);

      const pushMerged = await fetch(`${aliceUrl}/api/git/push`, { method: "POST" });
      assert.equal(pushMerged.status, 200);

      const mergedTex = await fs.readFile(path.join(aliceDir, "main.tex"), "utf8");
      assert(mergedTex.includes("Alice revision."));
      assert(mergedTex.includes("Bob revision."));

      const finalCommentsRes = await fetch(`${aliceUrl}/api/comments`);
      const finalComments = (await finalCommentsRes.json()) as { comments: ProjectComment[] };
      assert.equal(finalComments.comments.length, 3);
    });
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
