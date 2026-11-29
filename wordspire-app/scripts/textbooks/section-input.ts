import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { textbookPageAuditStatuses, textbookSectionEvidenceKinds, textbookSectionKinds } from "../../src/lib/db/textbook-sections-schema";
import { fingerprint, hash, identifier, parseRecord, readUtf8 } from "./input";

const positive = z.int().min(1).max(2_147_483_647);
const label = z.string().trim().min(1).max(120).refine(value => value.isWellFormed() && !/\p{Cc}/u.test(value));
const evidence = z.strictObject({
  kind: z.enum(textbookSectionEvidenceKinds),
  viewer_page: positive,
  block_order: positive.nullable().optional().transform(value => value ?? null),
});
const section = z.strictObject({
  key: identifier,
  kind: z.enum(textbookSectionKinds),
  parent_key: identifier.nullable(),
  position: positive,
  title: label,
});
const page = z.strictObject({
  viewer_page: positive,
  pdf_page: positive,
  image_sha256: hash,
  printed_page_label: label.nullable(),
  status: z.enum(textbookPageAuditStatuses),
  section_keys: z.array(identifier),
  evidence: z.array(evidence).min(1),
});

// 标题使用索引标签。审计原文、识别文本和私有文件路径留在本地审计目录。
const audit = z.strictObject({
  schema_version: z.literal(1),
  book_id: identifier,
  edition_key: identifier,
  source_sha256: hash,
  ocr_batch_sha256: hash,
  sections: z.array(section).min(1),
  pages: z.array(page).min(1),
});

export type SectionAudit = z.output<typeof audit>;

function validateHierarchy(sections: SectionAudit["sections"]) {
  const byKey = new Map(sections.map(entry => [entry.key, entry]));
  if (byKey.size !== sections.length) throw new Error("教材章节标识重复");
  const positions = new Set<string>();
  for (const entry of sections) {
    if (entry.parent_key === null && entry.kind === "lesson") throw new Error(`课时 ${entry.key} 缺少所属单元`);
    if (entry.parent_key !== null) {
      const parent = byKey.get(entry.parent_key);
      if ((entry.kind !== "lesson" && entry.kind !== "review") || parent?.kind !== "unit") {
        throw new Error(`章节 ${entry.key} 的父级无效，课时和单元复习须指向已登记的单元`);
      }
    }
    const position = `${entry.parent_key ?? ""}:${entry.position}`;
    if (positions.has(position)) throw new Error(`章节 ${entry.key} 的同级顺序重复`);
    positions.add(position);
  }
  return byKey;
}

export function compareSectionKeys(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1;
}

export async function readPrivateAudit(path: string) {
  const scratch = fileURLToPath(new URL("../../../.scratch/", import.meta.url));
  const absolute = await realpath(path);
  const name = relative(await realpath(scratch), absolute);
  if (!name || isAbsolute(name) || name === ".." || name.startsWith(`..${sep}`)) {
    throw new Error("教材审计输入必须保存在项目的 .scratch 目录中");
  }
  return readUtf8(absolute);
}

export async function loadSectionAudit(path: string) {
  const parsed = parseRecord(await readPrivateAudit(path), audit, "教材章节审计");
  const byKey = validateHierarchy(parsed.sections);
  const viewerPages = new Set<number>();
  const pdfPages = new Set<number>();
  for (const page of parsed.pages) {
    if (viewerPages.has(page.viewer_page) || pdfPages.has(page.pdf_page)) {
      throw new Error(`教材物理页重复，阅读器页 ${page.viewer_page}，PDF 页 ${page.pdf_page}`);
    }
    if (page.viewer_page > parsed.pages.length || page.pdf_page > parsed.pages.length) {
      throw new Error(`教材物理页不连续，阅读器页 ${page.viewer_page}，PDF 页 ${page.pdf_page}`);
    }
    viewerPages.add(page.viewer_page);
    pdfPages.add(page.pdf_page);

    if (page.status === "confirmed" && !page.section_keys.length) throw new Error(`第 ${page.viewer_page} 页已经确认，须关联一个章节`);
    if (new Set(page.section_keys).size !== page.section_keys.length || page.section_keys.some(key => !byKey.has(key))) {
      throw new Error(`第 ${page.viewer_page} 页的章节关联缺失或重复`);
    }
    const anchors = new Set<string>();
    for (const entry of page.evidence) {
      const key = `${entry.kind}:${entry.viewer_page}:${entry.block_order ?? ""}`;
      if (anchors.has(key) || entry.viewer_page > parsed.pages.length || (entry.kind === "ocr" && entry.block_order === null)) {
        throw new Error(`第 ${page.viewer_page} 页的证据重复、越界或缺少 OCR 块序`);
      }
      anchors.add(key);
    }
    page.section_keys.sort(compareSectionKeys);
    page.evidence.sort((a, b) => compareSectionKeys(a.kind, b.kind) || a.viewer_page - b.viewer_page || (a.block_order ?? 0) - (b.block_order ?? 0));
  }
  parsed.sections.sort((a, b) => compareSectionKeys(a.key, b.key));
  parsed.pages.sort((a, b) => a.viewer_page - b.viewer_page);
  return { audit: parsed, sha256: fingerprint(parsed) };
}
