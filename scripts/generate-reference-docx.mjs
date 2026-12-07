import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { decodeZip, encodeZip } from "../apps/server/src/zip.ts";

function resolvePandoc() {
  const candidates = [
    "pandoc",
    path.join(process.env.LOCALAPPDATA || "", "Pandoc", "pandoc.exe"),
    "C:\\Program Files\\Pandoc\\pandoc.exe",
  ];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ["--version"], { stdio: "ignore", windowsHide: true });
      return bin;
    } catch {
      // Try next binary location
    }
  }
  throw new Error("Pandoc is required to build templates/reference.docx");
}

function buildAcademicTableStyle() {
  return `  <w:style w:type="table" w:styleId="Table">
    <w:name w:val="Table"/>
    <w:basedOn w:val="TableNormal"/>
    <w:qFormat/>
    <w:tblPr>
      <w:tblBorders>
        <w:top w:val="single" w:sz="12" w:space="0" w:color="1E293B"/>
        <w:bottom w:val="single" w:sz="12" w:space="0" w:color="1E293B"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:left w:val="none"/>
        <w:right w:val="none"/>
        <w:insideV w:val="none"/>
      </w:tblBorders>
      <w:tblCellMar>
        <w:top w:w="72" w:type="dxa"/>
        <w:left w:w="120" w:type="dxa"/>
        <w:bottom w:w="72" w:type="dxa"/>
        <w:right w:w="120" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>
    <w:tblStylePr w:type="firstRow">
      <w:rPr>
        <w:b/>
      </w:rPr>
      <w:tcPr>
        <w:tcBorders>
          <w:bottom w:val="single" w:sz="8" w:space="0" w:color="1E293B"/>
        </w:tcBorders>
        <w:shd w:val="clear" w:color="auto" w:fill="F1F5F9"/>
      </w:tcPr>
    </w:tblStylePr>
  </w:style>`;
}

const pandocBin = resolvePandoc();
const rawRef = execFileSync(pandocBin, ["--print-default-data-file", "reference.docx"], {
  maxBuffer: 5 * 1024 * 1024,
  windowsHide: true,
});

const entries = decodeZip(rawRef);
const updated = entries.map((entry) => {
  if (entry.name !== "word/styles.xml") return entry;
  let xml = entry.data.toString("utf8");

  // Clean booktabs-inspired academic table style
  xml = xml.replace(/<w:style\b[^>]*w:styleId="Table"[\s\S]*?<\/w:style>/, buildAcademicTableStyle());

  // Comfortable default academic spacing & color on Normal / Headings / Captions
  xml = xml.replace(
    /(<w:style\b[^>]*w:styleId="Normal"[\s\S]*?<w:spacing\b[^>]*)\/>/,
    '$1 w:line="276" w:lineRule="auto"/>'
  );
  xml = xml.replace(
    /(<w:style\b[^>]*w:styleId="Heading1"[\s\S]*?<w:color w:val=")[^"]+(")/,
    "$10F172A$2"
  );
  xml = xml.replace(
    /(<w:style\b[^>]*w:styleId="Heading2"[\s\S]*?<w:color w:val=")[^"]+(")/,
    "$11E293B$2"
  );

  return { name: entry.name, data: Buffer.from(xml, "utf8") };
});

const outPath = path.resolve(import.meta.dirname, "../templates/reference.docx");
fs.writeFileSync(outPath, encodeZip(updated));
console.log(`Generated ${outPath} (${fs.statSync(outPath).size} bytes)`);
