import { Node as PMNode, Schema, type Mark } from "prosemirror-model";
import {
  parseLatexToVisual,
  serializeInlineLatex,
  serializeVisualBlock,
  serializeVisualToLatex,
  type EquationEnv,
  type VisualBlockNode,
  type VisualDocument,
  type VisualInlineNode,
} from "./visualDoc.ts";

export const visualSchema = new Schema({
  nodes: {
    doc: {
      content: "block+",
    },
    section: {
      group: "block",
      content: "inline*",
      defining: true,
      attrs: {
        blockId: { default: "" },
        level: { default: 1 },
        starred: { default: false },
        label: { default: null as string | null },
      },
      toDOM(node) {
        const tag = node.attrs.level === 1 ? "h2" : node.attrs.level === 2 ? "h3" : "h4";
        return [tag, { class: "pm-section" }, 0];
      },
    },
    paragraph: {
      group: "block",
      content: "inline*",
      attrs: {
        blockId: { default: "" },
      },
      toDOM() {
        return ["p", { class: "pm-paragraph" }, 0];
      },
    },
    bullet_list: {
      group: "block",
      content: "list_item+",
      attrs: {
        blockId: { default: "" },
      },
      toDOM() {
        return ["ul", { class: "pm-list" }, 0];
      },
    },
    ordered_list: {
      group: "block",
      content: "list_item+",
      attrs: {
        blockId: { default: "" },
      },
      toDOM() {
        return ["ol", { class: "pm-list" }, 0];
      },
    },
    list_item: {
      content: "inline*",
      defining: true,
      toDOM() {
        return ["li", 0];
      },
    },
    equation: {
      group: "block",
      atom: true,
      attrs: {
        blockId: { default: "" },
        env: { default: "equation" as EquationEnv },
        latex: { default: "" },
        label: { default: null as string | null },
      },
      toDOM(node) {
        const lbl = node.attrs.label ? ` (${node.attrs.label})` : "";
        return [
          "div",
          { class: "pm-atom-block pm-equation-card", contenteditable: "false" },
          ["div", { class: "pm-atom-tag" }, `Equation (${String(node.attrs.env)})${lbl}`],
          ["code", { class: "pm-atom-code" }, String(node.attrs.latex)],
        ];
      },
    },
    figure: {
      group: "block",
      atom: true,
      attrs: {
        blockId: { default: "" },
        placement: { default: "" },
        centered: { default: true },
        imagePath: { default: null as string | null },
        widthSpec: { default: null as string | null },
        caption: { default: null as string | null },
        label: { default: null as string | null },
        rawBody: { default: null as string | null },
      },
      toDOM(node) {
        const summary = node.attrs.imagePath
          ? `Figure: ${String(node.attrs.imagePath)}`
          : node.attrs.rawBody
            ? "Figure (custom / TikZ LaTeX)"
            : "Figure";
        const cap = node.attrs.caption ? ` — "${String(node.attrs.caption)}"` : "";
        return [
          "div",
          { class: "pm-atom-block pm-figure-card", contenteditable: "false" },
          ["div", { class: "pm-atom-tag" }, `${summary}${cap}`],
        ];
      },
    },
    table_block: {
      group: "block",
      atom: true,
      attrs: {
        blockId: { default: "" },
        placement: { default: "" },
        caption: { default: null as string | null },
        label: { default: null as string | null },
        colSpec: { default: "" },
        booktabs: { default: true },
        headers: { default: [] as string[] },
        rows: { default: [] as string[][] },
        rawBody: { default: null as string | null },
      },
      toDOM(node) {
        const cap = node.attrs.caption ? `: ${String(node.attrs.caption)}` : "";
        const dims = node.attrs.rawBody
          ? "custom LaTeX table"
          : `${(node.attrs.rows as string[][]).length} rows x ${(node.attrs.headers as string[]).length} cols`;
        return [
          "div",
          { class: "pm-atom-block pm-table-card", contenteditable: "false" },
          ["div", { class: "pm-atom-tag" }, `Table${cap} (${dims})`],
        ];
      },
    },
    raw_block: {
      group: "block",
      atom: true,
      attrs: {
        blockId: { default: "" },
        raw: { default: "" },
      },
      toDOM(node) {
        const preview = String(node.attrs.raw).replace(/\s+/g, " ").slice(0, 110);
        return [
          "div",
          { class: "pm-atom-block pm-raw-card", contenteditable: "false" },
          ["div", { class: "pm-atom-tag" }, "Raw LaTeX Block"],
          ["code", { class: "pm-atom-code" }, preview],
        ];
      },
    },
    text: {
      group: "inline",
    },
    inline_math: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        delimiter: { default: "$" as "$" | "\\(" },
        latex: { default: "" },
      },
      toDOM(node) {
        return ["span", { class: "pm-inline-chip pm-chip-math" }, `$${String(node.attrs.latex)}$`];
      },
    },
    cite_atom: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        macro: { default: "cite" },
        optArgs: { default: [] as string[] },
        keys: { default: [] as string[] },
      },
      toDOM(node) {
        return ["span", { class: "pm-inline-chip pm-chip-cite" }, `[${(node.attrs.keys as string[]).join(", ")}]`];
      },
    },
    ref_atom: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        macro: { default: "ref" },
        key: { default: "" },
      },
      toDOM(node) {
        return ["span", { class: "pm-inline-chip pm-chip-ref" }, `${String(node.attrs.macro)}:${String(node.attrs.key)}`];
      },
    },
    raw_inline: {
      group: "inline",
      inline: true,
      atom: true,
      attrs: {
        raw: { default: "" },
      },
      toDOM(node) {
        return ["span", { class: "pm-inline-chip pm-chip-raw" }, String(node.attrs.raw)];
      },
    },
  },
  marks: {
    bold: {
      toDOM() {
        return ["strong", 0];
      },
    },
    italic: {
      attrs: {
        macro: { default: "textit" as "textit" | "emph" },
      },
      toDOM() {
        return ["em", 0];
      },
    },
    code: {
      toDOM() {
        return ["code", { class: "pm-inline-code" }, 0];
      },
    },
  },
});

function inlinesToPMNodes(inlines: VisualInlineNode[], activeMarks: readonly Mark[] = []): PMNode[] {
  const out: PMNode[] = [];
  for (const node of inlines) {
    switch (node.type) {
      case "text":
        if (node.text.length > 0) {
          out.push(visualSchema.text(node.text, activeMarks));
        }
        break;
      case "bold":
        out.push(...inlinesToPMNodes(node.children, [...activeMarks, visualSchema.marks.bold.create()]));
        break;
      case "italic":
        out.push(
          ...inlinesToPMNodes(node.children, [
            ...activeMarks,
            visualSchema.marks.italic.create({ macro: node.macro }),
          ])
        );
        break;
      case "code":
        if (node.text.length > 0) {
          out.push(visualSchema.text(node.text, [...activeMarks, visualSchema.marks.code.create()]));
        }
        break;
      case "inlineMath":
        out.push(visualSchema.nodes.inline_math.create({ delimiter: node.delimiter, latex: node.latex }));
        break;
      case "cite":
        out.push(
          visualSchema.nodes.cite_atom.create({
            macro: node.macro,
            optArgs: [...node.optArgs],
            keys: [...node.keys],
          })
        );
        break;
      case "ref":
        out.push(visualSchema.nodes.ref_atom.create({ macro: node.macro, key: node.key }));
        break;
      case "rawInline":
        out.push(visualSchema.nodes.raw_inline.create({ raw: node.raw }));
        break;
    }
  }
  return out;
}

function pmContainerToInlines(parent: PMNode): VisualInlineNode[] {
  const result: VisualInlineNode[] = [];

  for (let i = 0; i < parent.childCount; i++) {
    const child = parent.child(i);
    if (child.isText) {
      let current: VisualInlineNode = { type: "text", text: child.text ?? "" };
      // Apply marks cleanly inside-out: code, italic, bold
      const hasCode = child.marks.find((m) => m.type === visualSchema.marks.code);
      const hasItalic = child.marks.find((m) => m.type === visualSchema.marks.italic);
      const hasBold = child.marks.find((m) => m.type === visualSchema.marks.bold);
      if (hasCode) {
        current = { type: "code", text: child.text ?? "" };
      }
      if (hasItalic) {
        current = {
          type: "italic",
          macro: hasItalic.attrs.macro === "emph" ? "emph" : "textit",
          children: [current],
        };
      }
      if (hasBold) {
        current = { type: "bold", children: [current] };
      }
      result.push(current);
      continue;
    }

    switch (child.type.name) {
      case "inline_math":
        result.push({
          type: "inlineMath",
          delimiter: child.attrs.delimiter === "\\(" ? "\\(" : "$",
          latex: String(child.attrs.latex ?? ""),
        });
        break;
      case "cite_atom":
        result.push({
          type: "cite",
          macro: String(child.attrs.macro ?? "cite"),
          optArgs: [...((child.attrs.optArgs as string[]) ?? [])],
          keys: [...((child.attrs.keys as string[]) ?? [])],
        });
        break;
      case "ref_atom":
        result.push({
          type: "ref",
          macro: String(child.attrs.macro ?? "ref"),
          key: String(child.attrs.key ?? ""),
        });
        break;
      case "raw_inline":
        result.push({
          type: "rawInline",
          raw: String(child.attrs.raw ?? ""),
        });
        break;
    }
  }

  return result;
}

/**
 * Converts a parsed VisualDocument into an editable ProseMirror document node.
 */
export function visualDocToProseMirror(doc: VisualDocument): PMNode {
  if (doc.blocks.length === 0) {
    return visualSchema.nodes.doc.create(null, [
      visualSchema.nodes.paragraph.create({ blockId: "__empty__" }),
    ]);
  }

  const children: PMNode[] = doc.blocks.map((block) => {
    switch (block.type) {
      case "section":
        return visualSchema.nodes.section.create(
          {
            blockId: block.id,
            level: block.level,
            starred: block.starred,
            label: block.label,
          },
          inlinesToPMNodes(block.inlines)
        );
      case "paragraph":
        return visualSchema.nodes.paragraph.create(
          { blockId: block.id },
          inlinesToPMNodes(block.inlines)
        );
      case "list": {
        const listType = block.ordered ? visualSchema.nodes.ordered_list : visualSchema.nodes.bullet_list;
        const items = block.items.map((itemInlines) =>
          visualSchema.nodes.list_item.create(null, inlinesToPMNodes(itemInlines))
        );
        return listType.create({ blockId: block.id }, items);
      }
      case "equation":
        return visualSchema.nodes.equation.create({
          blockId: block.id,
          env: block.env,
          latex: block.latex,
          label: block.label,
        });
      case "figure":
        return visualSchema.nodes.figure.create({
          blockId: block.id,
          placement: block.placement,
          centered: block.centered,
          imagePath: block.imagePath,
          widthSpec: block.widthSpec,
          caption: block.caption,
          label: block.label,
          rawBody: block.rawBody,
        });
      case "table":
        return visualSchema.nodes.table_block.create({
          blockId: block.id,
          placement: block.placement,
          caption: block.caption,
          label: block.label,
          colSpec: block.colSpec,
          booktabs: block.booktabs,
          headers: [...block.headers],
          rows: block.rows.map((r) => [...r]),
          rawBody: block.rawBody,
        });
      case "rawBlock":
        return visualSchema.nodes.raw_block.create({
          blockId: block.id,
          raw: block.raw,
        });
    }
  });

  return visualSchema.nodes.doc.create(null, children);
}

function pmNodeToVisualCandidate(node: PMNode, leadingTrivia: string): VisualBlockNode {
  const id = String(node.attrs.blockId || `pm-${Math.random().toString(36).slice(2, 8)}`);

  switch (node.type.name) {
    case "section": {
      const candidate: VisualBlockNode = {
        id,
        type: "section",
        leadingTrivia,
        rawSource: "",
        dirty: true,
        level: (node.attrs.level === 2 || node.attrs.level === 3 ? node.attrs.level : 1) as 1 | 2 | 3,
        starred: Boolean(node.attrs.starred),
        inlines: pmContainerToInlines(node),
        label: typeof node.attrs.label === "string" && node.attrs.label ? node.attrs.label : null,
      };
      return candidate;
    }
    case "paragraph":
      return {
        id,
        type: "paragraph",
        leadingTrivia,
        rawSource: "",
        dirty: true,
        inlines: pmContainerToInlines(node),
      };
    case "bullet_list":
    case "ordered_list": {
      const items: VisualInlineNode[][] = [];
      for (let i = 0; i < node.childCount; i++) {
        items.push(pmContainerToInlines(node.child(i)));
      }
      return {
        id,
        type: "list",
        leadingTrivia,
        rawSource: "",
        dirty: true,
        ordered: node.type.name === "ordered_list",
        items,
      };
    }
    case "equation":
      return {
        id,
        type: "equation",
        leadingTrivia,
        rawSource: "",
        dirty: true,
        env: (node.attrs.env || "equation") as EquationEnv,
        latex: String(node.attrs.latex ?? ""),
        label: typeof node.attrs.label === "string" && node.attrs.label ? node.attrs.label : null,
      };
    case "figure":
      return {
        id,
        type: "figure",
        leadingTrivia,
        rawSource: "",
        dirty: true,
        placement: String(node.attrs.placement ?? ""),
        centered: Boolean(node.attrs.centered),
        imagePath: typeof node.attrs.imagePath === "string" ? node.attrs.imagePath : null,
        widthSpec: typeof node.attrs.widthSpec === "string" ? node.attrs.widthSpec : null,
        caption: typeof node.attrs.caption === "string" ? node.attrs.caption : null,
        label: typeof node.attrs.label === "string" ? node.attrs.label : null,
        rawBody: typeof node.attrs.rawBody === "string" ? node.attrs.rawBody : null,
      };
    case "table_block":
      return {
        id,
        type: "table",
        leadingTrivia,
        rawSource: "",
        dirty: true,
        placement: String(node.attrs.placement ?? ""),
        caption: typeof node.attrs.caption === "string" ? node.attrs.caption : null,
        label: typeof node.attrs.label === "string" ? node.attrs.label : null,
        colSpec: String(node.attrs.colSpec ?? ""),
        booktabs: Boolean(node.attrs.booktabs),
        headers: [...((node.attrs.headers as string[]) ?? [])],
        rows: ((node.attrs.rows as string[][]) ?? []).map((r) => [...r]),
        rawBody: typeof node.attrs.rawBody === "string" ? node.attrs.rawBody : null,
      };
    default:
      return {
        id,
        type: "rawBlock",
        leadingTrivia,
        rawSource: "",
        dirty: true,
        raw: String(node.attrs.raw ?? ""),
      };
  }
}

function isBlockSemanticallyEqual(orig: VisualBlockNode, candidate: VisualBlockNode): boolean {
  if (orig.type !== candidate.type) return false;
  switch (orig.type) {
    case "section": {
      const c = candidate as typeof orig;
      return (
        orig.level === c.level &&
        orig.starred === c.starred &&
        orig.label === c.label &&
        serializeInlineLatex(orig.inlines) === serializeInlineLatex(c.inlines)
      );
    }
    case "paragraph": {
      const c = candidate as typeof orig;
      return serializeInlineLatex(orig.inlines) === serializeInlineLatex(c.inlines);
    }
    case "list": {
      const c = candidate as typeof orig;
      return (
        orig.ordered === c.ordered &&
        orig.items.length === c.items.length &&
        orig.items.every((item, idx) => serializeInlineLatex(item) === serializeInlineLatex(c.items[idx]))
      );
    }
    case "equation": {
      const c = candidate as typeof orig;
      return orig.env === c.env && orig.latex === c.latex && orig.label === c.label;
    }
    case "figure": {
      const c = candidate as typeof orig;
      return (
        orig.placement === c.placement &&
        orig.centered === c.centered &&
        orig.imagePath === c.imagePath &&
        orig.widthSpec === c.widthSpec &&
        orig.caption === c.caption &&
        orig.label === c.label &&
        orig.rawBody === c.rawBody
      );
    }
    case "table": {
      const c = candidate as typeof orig;
      return (
        orig.placement === c.placement &&
        orig.caption === c.caption &&
        orig.label === c.label &&
        orig.colSpec === c.colSpec &&
        orig.booktabs === c.booktabs &&
        orig.rawBody === c.rawBody &&
        JSON.stringify(orig.headers) === JSON.stringify(c.headers) &&
        JSON.stringify(orig.rows) === JSON.stringify(c.rows)
      );
    }
    case "rawBlock": {
      const c = candidate as typeof orig;
      return orig.raw === c.raw;
    }
  }
}

/**
 * Converts a ProseMirror document back into a VisualDocument, preserving untouched blocks verbatim.
 */
export function proseMirrorToVisualDoc(pmDoc: PMNode, baseDoc: VisualDocument): VisualDocument {
  if (
    baseDoc.blocks.length === 0 &&
    pmDoc.childCount === 1 &&
    pmDoc.child(0).type.name === "paragraph" &&
    pmDoc.child(0).attrs.blockId === "__empty__" &&
    pmDoc.child(0).textContent === ""
  ) {
    return baseDoc;
  }

  const byId = new Map<string, VisualBlockNode>();
  for (const blk of baseDoc.blocks) {
    byId.set(blk.id, blk);
  }

  const seenIds = new Set<string>();
  const blocks: VisualBlockNode[] = [];

  for (let i = 0; i < pmDoc.childCount; i++) {
    const child = pmDoc.child(i);
    const blockId = String(child.attrs.blockId || "");
    const orig = blockId && !seenIds.has(blockId) ? byId.get(blockId) : undefined;
    if (orig) seenIds.add(blockId);

    const defaultTrivia = i === 0 && !baseDoc.hasDocumentEnv ? "" : "\n\n";
    const candidate = pmNodeToVisualCandidate(child, orig ? orig.leadingTrivia : defaultTrivia);

    if (orig && isBlockSemanticallyEqual(orig, candidate)) {
      blocks.push(orig);
    } else {
      const newId = !orig || seenIds.has(`used-${orig.id}`) ? `blk-edit-${i + 1}-${Date.now()}` : orig.id;
      seenIds.add(`used-${newId}`);
      blocks.push({
        ...candidate,
        id: newId,
        rawSource: serializeVisualBlock(candidate, { forceReserialize: true }),
        dirty: true,
      });
    }
  }

  return {
    ...baseDoc,
    blocks,
  };
}

/**
 * Full helper: serializes a ProseMirror document against its base VisualDocument back to `.tex` source.
 */
export function proseMirrorToLatex(pmDoc: PMNode, baseDoc: VisualDocument): string {
  return serializeVisualToLatex(proseMirrorToVisualDoc(pmDoc, baseDoc));
}

export function latexToProseMirror(source: string): { visualDoc: VisualDocument; pmDoc: PMNode } {
  const visualDoc = parseLatexToVisual(source);
  return { visualDoc, pmDoc: visualDocToProseMirror(visualDoc) };
}
