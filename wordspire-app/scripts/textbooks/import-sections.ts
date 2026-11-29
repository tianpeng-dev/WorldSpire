import { parseArgs } from "node:util";
import { and, eq, inArray } from "drizzle-orm";
import { textbookBatchPages, textbookBooks, textbookEditions, textbookImportBatches, textbookOcrBlocks, textbookPages } from "../../src/lib/db/textbook-schema";
import { textbookPageSections, textbookSectionBatches, textbookSectionPageAudits, textbookSections } from "../../src/lib/db/textbook-sections-schema";
import { fingerprint } from "./input";
import { reportTextbookFailure, textbookTransaction, type TextbookTransaction } from "./local-database";
import { compareSectionKeys, loadSectionAudit, type SectionAudit } from "./section-input";

async function validateSources(tx: TextbookTransaction, audit: SectionAudit) {
  const [edition] = await tx.select({ id: textbookEditions.id, sourceSha256: textbookEditions.sourceSha256, pageCount: textbookEditions.pageCount })
    .from(textbookEditions).innerJoin(textbookBooks, eq(textbookEditions.bookId, textbookBooks.id))
    .where(and(eq(textbookBooks.id, audit.book_id), eq(textbookEditions.editionKey, audit.edition_key)));
  if (!edition || edition.sourceSha256 !== audit.source_sha256) throw new Error("审计的书目、版次或原件 SHA-256 与私有教材库不符");
  if (edition.pageCount !== audit.pages.length) throw new Error(`教材物理页缺失，数据库登记 ${edition.pageCount} 页，审计提供 ${audit.pages.length} 页`);

  const [ocr] = await tx.select({ mode: textbookImportBatches.mode, target: textbookImportBatches.target, pageCount: textbookImportBatches.pageCount })
    .from(textbookImportBatches).where(and(eq(textbookImportBatches.editionId, edition.id), eq(textbookImportBatches.sha256, audit.ocr_batch_sha256)));
  if (!ocr || ocr.target !== "local" || ocr.mode !== "complete" || ocr.pageCount !== edition.pageCount) {
    throw new Error("章节审计须指向同一版次的本地整册 OCR 批次");
  }
  const physical = await tx.select({
    viewer_page: textbookPages.viewerPage,
    pdf_page: textbookPages.pdfPage,
    image_sha256: textbookPages.imageSha256,
  }).from(textbookPages).innerJoin(textbookBatchPages, and(
    eq(textbookBatchPages.editionId, textbookPages.editionId), eq(textbookBatchPages.viewerPage, textbookPages.viewerPage),
    eq(textbookBatchPages.batchSha256, audit.ocr_batch_sha256),
  )).where(eq(textbookPages.editionId, edition.id)).orderBy(textbookPages.viewerPage);
  if (physical.length !== edition.pageCount) throw new Error("本地整册 OCR 批次的实际物理页记录不全");
  for (const [index, record] of physical.entries()) {
    const page = audit.pages[index];
    if (page.viewer_page !== record.viewer_page || page.pdf_page !== record.pdf_page || page.image_sha256 !== record.image_sha256) {
      throw new Error(`审计第 ${page.viewer_page} 页的阅读器页序、PDF 页序或原图 SHA-256 与登记原件不符`);
    }
  }

  const blockEvidence = audit.pages.flatMap(page => page.evidence).filter(entry => entry.block_order !== null);
  if (blockEvidence.length) {
    const citedPages = [...new Set(blockEvidence.map(entry => entry.viewer_page))];
    const blocks = await tx.select({ viewerPage: textbookOcrBlocks.viewerPage, readingOrder: textbookOcrBlocks.readingOrder }).from(textbookOcrBlocks)
      .where(and(eq(textbookOcrBlocks.editionId, edition.id), eq(textbookOcrBlocks.batchSha256, audit.ocr_batch_sha256), inArray(textbookOcrBlocks.viewerPage, citedPages)));
    const keys = new Set(blocks.map(block => `${block.viewerPage}:${block.readingOrder}`));
    const missing = blockEvidence.find(entry => !keys.has(`${entry.viewer_page}:${entry.block_order}`));
    if (missing) throw new Error(`OCR 证据第 ${missing.viewer_page} 页的第 ${missing.block_order} 块不存在`);
  }
  return { editionId: edition.id, physical };
}

function* chunks<T>(rows: T[]) {
  for (let index = 0; index < rows.length; index += 500) yield rows.slice(index, index + 500);
}

async function writeAndVerify(tx: TextbookTransaction, editionId: string, sha256: string, audit: SectionAudit, physical: Awaited<ReturnType<typeof validateSources>>["physical"]) {
  const batchKey = { editionId, batchSha256: sha256 };
  const links = audit.pages.flatMap(page => page.section_keys.map(sectionKey => ({ ...batchKey, viewerPage: page.viewer_page, sectionKey })));
  const [newBatch] = await tx.insert(textbookSectionBatches).values({
    editionId,
    sha256,
    ocrBatchSha256: audit.ocr_batch_sha256,
    formatVersion: audit.schema_version,
    sectionCount: audit.sections.length,
    pageCount: audit.pages.length,
    linkCount: links.length,
  }).onConflictDoNothing({ target: [textbookSectionBatches.editionId, textbookSectionBatches.sha256] }).returning({ sha256: textbookSectionBatches.sha256 });

  if (newBatch) {
    const sections = audit.sections.map(section => ({
      ...batchKey,
      key: section.key,
      kind: section.kind,
      parentKey: section.parent_key,
      position: section.position,
      title: section.title,
    })).sort((a, b) => Number(a.parentKey !== null) - Number(b.parentKey !== null));
    for (const rows of chunks(sections)) await tx.insert(textbookSections).values(rows);
    for (const rows of chunks(audit.pages)) await tx.insert(textbookSectionPageAudits).values(rows.map(page => ({
      ...batchKey,
      viewerPage: page.viewer_page,
      printedPageLabel: page.printed_page_label,
      status: page.status,
      evidence: page.evidence,
    })));
    for (const rows of chunks(links)) await tx.insert(textbookPageSections).values(rows);
  }

  const [batch] = await tx.select().from(textbookSectionBatches).where(and(eq(textbookSectionBatches.editionId, editionId), eq(textbookSectionBatches.sha256, sha256)));
  const sections = await tx.select({
    key: textbookSections.key, kind: textbookSections.kind, parent_key: textbookSections.parentKey,
    position: textbookSections.position, title: textbookSections.title,
  }).from(textbookSections).where(and(eq(textbookSections.editionId, editionId), eq(textbookSections.batchSha256, sha256)));
  const pageAudits = await tx.select({
    viewer_page: textbookSectionPageAudits.viewerPage, printed_page_label: textbookSectionPageAudits.printedPageLabel,
    status: textbookSectionPageAudits.status, evidence: textbookSectionPageAudits.evidence,
  }).from(textbookSectionPageAudits).where(and(eq(textbookSectionPageAudits.editionId, editionId), eq(textbookSectionPageAudits.batchSha256, sha256)))
    .orderBy(textbookSectionPageAudits.viewerPage);
  const pageLinks = await tx.select({ viewerPage: textbookPageSections.viewerPage, sectionKey: textbookPageSections.sectionKey }).from(textbookPageSections)
    .where(and(eq(textbookPageSections.editionId, editionId), eq(textbookPageSections.batchSha256, sha256)));
  const byPage = new Map<number, string[]>();
  for (const { viewerPage, sectionKey } of pageLinks) {
    const keys = byPage.get(viewerPage) ?? [];
    keys.push(sectionKey);
    byPage.set(viewerPage, keys);
  }
  const byPhysicalPage = new Map(physical.map(record => [record.viewer_page, record]));
  const pages = pageAudits.map(page => ({
    ...byPhysicalPage.get(page.viewer_page),
    ...page,
    section_keys: (byPage.get(page.viewer_page) ?? []).sort(compareSectionKeys),
  }));
  sections.sort((a, b) => compareSectionKeys(a.key, b.key));
  const readback = { ...audit, schema_version: batch.formatVersion, ocr_batch_sha256: batch.ocrBatchSha256, sections, pages };
  if (batch.sectionCount !== sections.length || batch.pageCount !== pages.length || batch.linkCount !== pageLinks.length || fingerprint(readback) !== sha256) {
    throw new Error(`章节索引批次 ${sha256} 的回读内容或数量不符`);
  }
  return { status: newBatch ? "imported" : "already_imported", readbackVerified: true };
}

async function main() {
  const { values } = parseArgs({ options: { input: { type: "string" }, "dry-run": { type: "boolean", default: false } } });
  if (!values.input) throw new Error("需要 --input PATH 指定 .scratch 下的整册章节审计，可使用 --dry-run 校验");
  const { audit, sha256 } = await loadSectionAudit(values.input);
  const dry = values["dry-run"] ?? false;
  const result = await textbookTransaction(dry, async tx => {
    const { editionId, physical } = await validateSources(tx, audit);
    return dry ? { status: "validated", readbackVerified: false } : writeAndVerify(tx, editionId, sha256, audit, physical);
  });
  console.log(JSON.stringify({
    ...result,
    bookId: audit.book_id,
    editionKey: audit.edition_key,
    batchSha256: sha256,
    ocrBatchSha256: audit.ocr_batch_sha256,
    sections: audit.sections.length,
    pages: audit.pages.length,
    links: audit.pages.reduce((count, page) => count + page.section_keys.length, 0),
    pagesNeedingReview: audit.pages.filter(page => page.status === "needs_review").map(page => page.viewer_page),
  }, null, 2));
}

try {
  await main();
} catch (error) {
  reportTextbookFailure(error, "教材章节");
}
