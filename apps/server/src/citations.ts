import fs from "node:fs/promises";
import path from "node:path";
import { safeResolveInside } from "./security.ts";

export type CitationSource = "zotero" | "doi" | "arxiv" | "crossref";

export interface CitationCandidate {
  key: string;
  title: string;
  authors: string;
  year: string;
  venue: string;
  doi?: string;
  arxivId?: string;
  source: CitationSource;
  bibtex: string;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const QUERY_TIMEOUT_MS = 7000;
const citationCache = new Map<string, { expiresAt: number; results: CitationCandidate[] }>();

export function parseDoi(raw: string): string | null {
  const trimmed = raw.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "");
  const match = trimmed.match(/^(10\.\d{4,9}\/[^\s"<>]+)$/i);
  return match ? match[1].replace(/[.,;)]+$/, "") : null;
}

export function parseArxivId(raw: string): string | null {
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\/arxiv\.org\/(?:abs|pdf)\//i, "")
    .replace(/\.pdf$/i, "")
    .replace(/^arXiv:\s*/i, "");
  const newFmt = trimmed.match(/^(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
  if (newFmt) return newFmt[1];
  const oldFmt = trimmed.match(/^([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)$/i);
  return oldFmt ? oldFmt[1] : null;
}

export function sanitizeBibKey(raw: string): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9_:-]+/g, "")
    .replace(/^[^A-Za-z0-9]+/, "");
  return cleaned || "ref";
}

export function hasBibKey(bibContent: string, key: string): boolean {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`@[A-Za-z]+\\s*\\{\\s*${escaped}\\s*,`, "i").test(bibContent);
}

function escapeBibValue(value: string): string {
  return value.replace(/\s+/g, " ").trim().replace(/([&%$#_{}])/g, "\\$1");
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function formatArxivBibtex(meta: {
  arxivId: string;
  title: string;
  authors: string[];
  year: string;
  primaryClass?: string;
}): { key: string; bibtex: string } {
  const firstAuthor = meta.authors[0] || "Author";
  const surname = firstAuthor.trim().split(/\s+/).pop() || "Author";
  const key = sanitizeBibKey(`${surname.toLowerCase()}${meta.year}arxiv${meta.arxivId.replace(/[^0-9]/g, "").slice(0, 6)}`);
  const authorLine = meta.authors.join(" and ") || "Unknown";
  const lines = [
    `@article{${key},`,
    `  title = {${escapeBibValue(meta.title)}},`,
    `  author = {${authorLine}},`,
    `  year = {${meta.year}},`,
    `  journal = {arXiv preprint arXiv:${meta.arxivId}},`,
    `  eprint = {${meta.arxivId}},`,
    `  archivePrefix = {arXiv},`,
    ...(meta.primaryClass ? [`  primaryClass = {${meta.primaryClass}},`] : []),
    `}`,
  ];
  return { key, bibtex: lines.join("\n") };
}

function extractBibKeyFromEntry(bibtex: string): string {
  const m = bibtex.match(/@[A-Za-z]+\s*\{\s*([^,\s]+)\s*,/);
  return m ? m[1].trim() : "ref";
}

function extractBibField(bibtex: string, field: string): string {
  const m = bibtex.match(new RegExp(`\\b${field}\\s*=\\s*(?:\\{([\\s\\S]*?)\\}|"([^"]*)")`, "i"));
  return (m?.[1] ?? m?.[2] ?? "").replace(/\s+/g, " ").trim();
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = QUERY_TIMEOUT_MS): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function queryZoteroBbt(query: string): Promise<CitationCandidate[]> {
  try {
    const res = await fetchWithTimeout(
      "http://127.0.0.1:23119/better-bibtex/json-rpc",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "item.search", params: [query], id: 1 }),
      },
      1500
    );
    if (!res.ok) return [];
    const payload = (await res.json()) as {
      result?: Array<{ citekey?: string; citationKey?: string; title?: string; author?: Array<{ family?: string; given?: string }>; date?: string; "container-title"?: string; DOI?: string }>;
    };
    const items = Array.isArray(payload.result) ? payload.result.slice(0, 5) : [];
    const out: CitationCandidate[] = [];
    for (const item of items) {
      const key = sanitizeBibKey(item.citationKey || item.citekey || item.title || "zoteroRef");
      const authors = Array.isArray(item.author)
        ? item.author.map((a) => [a.given, a.family].filter(Boolean).join(" ")).filter(Boolean).join(" and ")
        : "Unknown";
      const year = String(item.date || "").match(/\d{4}/)?.[0] || "";
      const title = item.title || "Untitled";
      const venue = item["container-title"] || "Zotero";
      const bibtex = [
        `@article{${key},`,
        `  title = {${escapeBibValue(title)}},`,
        `  author = {${authors}},`,
        ...(year ? [`  year = {${year}},`] : []),
        ...(venue ? [`  journal = {${escapeBibValue(venue)}},`] : []),
        ...(item.DOI ? [`  doi = {${item.DOI}},`] : []),
        `}`,
      ].join("\n");
      out.push({ key, title, authors, year, venue, doi: item.DOI, source: "zotero", bibtex });
    }
    return out;
  } catch {
    return [];
  }
}

async function resolveDoiCandidate(doi: string): Promise<CitationCandidate[]> {
  const res = await fetchWithTimeout(`https://api.crossref.org/works/${encodeURIComponent(doi)}/transform/application/x-bibtex`, {
    headers: { Accept: "application/x-bibtex", "User-Agent": "PaperForge/0.2.3 (https://github.com/Mylavamsikrishna123/paperforge)" },
  });
  if (!res.ok) return [];
  const bibtex = (await res.text()).trim();
  if (!bibtex.startsWith("@")) return [];
  return [
    {
      key: extractBibKeyFromEntry(bibtex),
      title: extractBibField(bibtex, "title") || doi,
      authors: extractBibField(bibtex, "author") || "Unknown",
      year: extractBibField(bibtex, "year") || "",
      venue: extractBibField(bibtex, "journal") || extractBibField(bibtex, "booktitle") || "Crossref DOI",
      doi,
      source: "doi",
      bibtex,
    },
  ];
}

async function resolveArxivCandidate(arxivId: string): Promise<CitationCandidate[]> {
  const res = await fetchWithTimeout(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`);
  if (!res.ok) return [];
  const xml = await res.text();
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/)?.[1];
  if (!entry) return [];
  const title = decodeXmlEntities((entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "").replace(/\s+/g, " ").trim());
  if (!title) return [];
  const authors = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)].map((m) => decodeXmlEntities(m[1].trim()));
  const published = entry.match(/<published>(\d{4})/)?.[1] || String(new Date().getFullYear());
  const primaryClass = entry.match(/<arxiv:primary_class[^>]*term="([^"]+)"/)?.[1];
  const { key, bibtex } = formatArxivBibtex({ arxivId, title, authors, year: published, primaryClass });
  return [
    {
      key,
      title,
      authors: authors.join(", "),
      year: published,
      venue: `arXiv:${arxivId}`,
      arxivId,
      source: "arxiv",
      bibtex,
    },
  ];
}

async function searchCrossrefWorks(query: string): Promise<CitationCandidate[]> {
  const res = await fetchWithTimeout(
    `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=5`,
    { headers: { "User-Agent": "PaperForge/0.2.3 (https://github.com/Mylavamsikrishna123/paperforge)" } }
  );
  if (!res.ok) return [];
  const payload = (await res.json()) as {
    message?: {
      items?: Array<{
        DOI?: string;
        title?: string[];
        author?: Array<{ given?: string; family?: string }>;
        issued?: { "date-parts"?: number[][] };
        "container-title"?: string[];
      }>;
    };
  };
  const items = payload.message?.items || [];
  return items.slice(0, 5).map((item) => {
    const title = item.title?.[0] || "Untitled";
    const authorsList = (item.author || []).map((a) => [a.given, a.family].filter(Boolean).join(" ")).filter(Boolean);
    const firstFamily = item.author?.[0]?.family || "Author";
    const year = String(item.issued?.["date-parts"]?.[0]?.[0] || "");
    const venue = item["container-title"]?.[0] || "Crossref";
    const key = sanitizeBibKey(`${firstFamily.toLowerCase()}${year}${title.split(/\s+/)[0] || ""}`);
    const bibtex = [
      `@article{${key},`,
      `  title = {${escapeBibValue(title)}},`,
      `  author = {${authorsList.join(" and ") || "Unknown"}},`,
      ...(year ? [`  year = {${year}},`] : []),
      ...(venue ? [`  journal = {${escapeBibValue(venue)}},`] : []),
      ...(item.DOI ? [`  doi = {${item.DOI}},`] : []),
      `}`,
    ].join("\n");
    return {
      key,
      title,
      authors: authorsList.join(", ") || "Unknown",
      year,
      venue,
      doi: item.DOI,
      source: "crossref",
      bibtex,
    };
  });
}

export async function resolveCitationQuery(rawQuery: string): Promise<CitationCandidate[]> {
  const query = rawQuery.trim();
  if (!query) return [];

  const cached = citationCache.get(query);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results;
  }

  const doi = parseDoi(query);
  const arxivId = doi ? null : parseArxivId(query);

  const [zoteroResults, remoteResults] = await Promise.all([
    queryZoteroBbt(query),
    doi ? resolveDoiCandidate(doi) : arxivId ? resolveArxivCandidate(arxivId) : searchCrossrefWorks(query),
  ]);

  const results = [...zoteroResults, ...remoteResults];
  citationCache.set(query, { expiresAt: Date.now() + CACHE_TTL_MS, results });
  return results;
}

export async function appendBibEntry(options: {
  projectRoot: string;
  bibFile: string;
  key: string;
  bibtex: string;
}): Promise<{ added: boolean; duplicate: boolean; key: string; bibFile: string }> {
  const cleanKey = sanitizeBibKey(options.key);
  const absBib = await safeResolveInside(options.projectRoot, options.bibFile);
  await fs.mkdir(path.dirname(absBib), { recursive: true });
  const existing = await fs.readFile(absBib, "utf8").catch(() => "");
  if (hasBibKey(existing, cleanKey)) {
    return { added: false, duplicate: true, key: cleanKey, bibFile: options.bibFile };
  }
  const normalized = options.bibtex.trim();
  const separator = existing.trim().length === 0 ? "" : existing.endsWith("\n") ? "\n" : "\n\n";
  await fs.writeFile(absBib, `${existing}${separator}${normalized}\n`, "utf8");
  return { added: true, duplicate: false, key: cleanKey, bibFile: options.bibFile };
}
