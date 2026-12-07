import fs from "node:fs/promises";
import path from "node:path";
import { safeResolveInside } from "./security.ts";

export interface TemplateInfo {
  id: string;
  name: string;
  description: string;
}

export const TEMPLATE_CATALOG: TemplateInfo[] = [
  {
    id: "ieee",
    name: "IEEE Conference",
    description: "Two-column IEEEtran conference paper with keywords and BibTeX.",
  },
  {
    id: "springer",
    name: "Springer LNCS",
    description: "Springer Lecture Notes in Computer Science (llncs) starter.",
  },
  {
    id: "thesis",
    name: "Thesis (Multi-Chapter)",
    description: "Single-column report layout with chapters/intro.tex split.",
  },
  {
    id: "article",
    name: "Generic Article",
    description: "Clean single-column article with abstract, equations, booktabs table, and BibTeX.",
  },
];

async function collectTemplateFiles(baseDir: string, relDir = ""): Promise<string[]> {
  const dirPath = relDir ? path.join(baseDir, relDir) : baseDir;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await collectTemplateFiles(baseDir, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files;
}

export async function applyStarterTemplate(options: {
  templatesDir: string;
  projectRoot: string;
  templateId: string;
  overwrite?: boolean;
}): Promise<{ written: string[]; skipped: string[] }> {
  const meta = TEMPLATE_CATALOG.find((t) => t.id === options.templateId);
  if (!meta) {
    throw new Error(`Unknown template ID: ${options.templateId}`);
  }
  const srcRoot = await safeResolveInside(options.templatesDir, meta.id);
  const relFiles = await collectTemplateFiles(srcRoot);
  const written: string[] = [];
  const skipped: string[] = [];

  for (const rel of relFiles) {
    const srcFile = await safeResolveInside(srcRoot, rel);
    const dstFile = await safeResolveInside(options.projectRoot, rel);
    let exists = false;
    try {
      await fs.access(dstFile);
      exists = true;
    } catch {
      exists = false;
    }
    if (exists && !options.overwrite) {
      skipped.push(rel);
      continue;
    }
    await fs.mkdir(path.dirname(dstFile), { recursive: true });
    await fs.copyFile(srcFile, dstFile);
    written.push(rel);
  }

  return { written, skipped };
}
