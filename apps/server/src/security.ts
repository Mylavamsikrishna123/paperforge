import fs from "node:fs/promises";
import path from "node:path";

export class PathSecurityError extends Error {
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "PathSecurityError";
  }
}

const DRIVE_PREFIX_RE = /^[A-Za-z]:/;

/**
 * Resolve a user-supplied relative path safely inside `rootDir`,
 * rejecting absolute paths, drive prefixes, colons (NTFS ADS), `..` traversal, NUL bytes, and symlink escapes.
 */
export async function safeResolveInside(rootDir: string, relativePath: string): Promise<string> {
  const cleaned = relativePath.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.includes("\0") || cleaned.includes(":") || cleaned.startsWith("/") || DRIVE_PREFIX_RE.test(cleaned)) {
    throw new PathSecurityError(`Unsafe path rejected: ${relativePath}`);
  }
  const segments = cleaned.split("/").filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === "." || seg === "..")) {
    throw new PathSecurityError(`Path traversal rejected: ${relativePath}`);
  }

  const realRoot = await fs.realpath(path.resolve(rootDir));
  const candidate = path.resolve(realRoot, ...segments);
  const rel = path.relative(realRoot, candidate);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new PathSecurityError(`Path escapes workspace root: ${relativePath}`);
  }

  // Verify realpath of existing target or nearest existing ancestor to catch symlink escapes.
  let probe = candidate;
  while (true) {
    try {
      const realProbe = await fs.realpath(probe);
      const realRel = path.relative(realRoot, realProbe);
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
        throw new PathSecurityError(`Symlink escapes workspace root: ${relativePath}`);
      }
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }

  return candidate;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function extractHostname(hostOrOrigin: string | undefined, isOrigin: boolean): string {
  if (!hostOrOrigin) return "";
  try {
    const urlStr = isOrigin ? hostOrOrigin : `http://${hostOrOrigin}`;
    return new URL(urlStr).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isLoopbackRequest(
  hostHeader: string | undefined,
  originHeader: string | undefined,
  secFetchSite?: string
): boolean {
  if (secFetchSite && secFetchSite.toLowerCase() === "cross-site") return false;
  if (!hostHeader) return false;
  const h = extractHostname(hostHeader, false);
  if (!LOOPBACK_HOSTS.has(h)) return false;
  if (originHeader) {
    const o = extractHostname(originHeader, true);
    if (!LOOPBACK_HOSTS.has(o)) return false;
  }
  return true;
}

/**
 * Returns true when `targetDir` resolves inside (or equal to) `rootDir` after following symlinks.
 */
export async function isPathInsideRoot(rootDir: string, targetDir: string): Promise<boolean> {
  try {
    const [realRoot, realTarget] = await Promise.all([
      fs.realpath(path.resolve(rootDir)),
      fs.realpath(path.resolve(targetDir)),
    ]);
    const rel = path.relative(realRoot, realTarget);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}
