import { parseArgs } from "node:util";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { textbookEditions, textbookPages } from "../../src/lib/db/textbook-schema";
import { textbookPageTranscripts, textbookSectionBatches, textbookSectionPageAudits, textbookTranscriptBatches } from "../../src/lib/db/textbook-sections-schema";
import { fingerprint, hash, identifier, parseRecord } from "./input";
import { reportTextbookFailure, textbookTransaction, type TextbookTransaction } from "./local-database";
import { readPrivateAudit } from "./section-input";

const page = z.strictObject({
  viewer_page: z.int().positive(),
  image_sha256: hash,
  text: z.string().max(100_000).refine(text => text.isWellFormed() && !text.includes("\0")),
  status: z.enum(["confirmed", "needs_review"]),
  issues: z.array(z.string().trim().min(1).max(4000)),
}).refine(row => (row.issues.length === 0) === (row.status === "confirmed"), "校对状态与待复核事项不符");

const batch = z.strictObject({
  schema_version: z.literal(1),
  book_id: identifier,
  edition_key: identifier,
  source_sha256: hash,
  section_batch_sha256: hash,
  pages: z.array(page).min(1).max(2500),
});
type Batch = z.output<typeof batch>;

async function validatePages(tx: TextbookTransaction, input: Batch) {
  const [edition] = await tx.select({ id: textbookEditions.id, pageCount: textbookEditions.pageCount }).from(textbookEditions)
    .innerJoin(textbookSectionBatches, and(eq(textbookSectionBatches.editionId, textbookEditions.id),
      eq(textbookSectionBatches.sha256, input.section_batch_sha256)))
    .where(and(eq(textbookEditions.bookId, input.book_id), eq(textbookEditions.editionKey, input.edition_key),
      eq(textbookEditions.sourceSha256, input.source_sha256)));
  if (!edition || edition.pageCount !== input.pages.length) throw new Error("原件、章节审计批次或整册页数不匹配");

  const mapped = await tx.select({ viewer_page: textbookPages.viewerPage, image_sha256: textbookPages.imageSha256 }).from(textbookPages)
    .innerJoin(textbookSectionPageAudits, and(eq(textbookSectionPageAudits.editionId, textbookPages.editionId),
      eq(textbookSectionPageAudits.viewerPage, textbookPages.viewerPage), eq(textbookSectionPageAudits.batchSha256, input.section_batch_sha256)))
    .where(eq(textbookPages.editionId, edition.id)).orderBy(asc(textbookPages.viewerPage));
  if (mapped.length !== edition.pageCount) throw new Error("已登记的章节审计未覆盖整册物理页");
  for (const [index, row] of mapped.entries()) {
    if (input.pages[index].viewer_page !== row.viewer_page || input.pages[index].image_sha256 !== row.image_sha256) {
      throw new Error(`校订稿第 ${row.viewer_page} 页的页序或原图 SHA-256 不匹配`);
    }
  }
  return edition.id;
}

async function storeTranscripts(tx: TextbookTransaction, input: Batch, editionId: string, sha256: string) {
  const sectionBatchSha256 = input.section_batch_sha256;
  const [created] = await tx.insert(textbookTranscriptBatches).values({
    editionId, sha256, sectionBatchSha256, pageCount: input.pages.length,
  }).onConflictDoNothing().returning({ sha256: textbookTranscriptBatches.sha256 });
  const identity = { editionId, batchSha256: sha256, sectionBatchSha256 };
  if (created) {
    for (let start = 0; start < input.pages.length; start += 100) {
      await tx.insert(textbookPageTranscripts).values(input.pages.slice(start, start + 100).map(row => ({
        ...identity, viewerPage: row.viewer_page, text: row.text, status: row.status, issues: row.issues,
      })));
    }
  }
  const [stored] = await tx.select({ count: textbookTranscriptBatches.pageCount }).from(textbookTranscriptBatches)
    .where(and(eq(textbookTranscriptBatches.editionId, editionId), eq(textbookTranscriptBatches.sha256, sha256),
      eq(textbookTranscriptBatches.sectionBatchSha256, sectionBatchSha256)));
  const pages = await tx.select({
    viewer_page: textbookPageTranscripts.viewerPage, image_sha256: textbookPages.imageSha256,
    text: textbookPageTranscripts.text, status: textbookPageTranscripts.status, issues: textbookPageTranscripts.issues,
  }).from(textbookPageTranscripts)
    .innerJoin(textbookPages, and(eq(textbookPages.editionId, textbookPageTranscripts.editionId),
      eq(textbookPages.viewerPage, textbookPageTranscripts.viewerPage)))
    .where(and(eq(textbookPageTranscripts.editionId, editionId), eq(textbookPageTranscripts.batchSha256, sha256)))
    .orderBy(asc(textbookPageTranscripts.viewerPage));
  if (stored?.count !== pages.length || fingerprint({ ...input, pages }) !== sha256) {
    throw new Error("回读的校订稿与导入批次不符");
  }
  return { status: created ? "imported" : "already_imported", readbackVerified: true };
}

async function main() {
  const { values } = parseArgs({ options: { input: { type: "string" }, "dry-run": { type: "boolean", default: false } } });
  if (!values.input) throw new Error("需要 --input PATH 指定 .scratch 下的整册校订稿");
  const input = parseRecord(await readPrivateAudit(values.input), batch, "教材校订稿");
  input.pages.sort((first, second) => first.viewer_page - second.viewer_page);
  if (input.pages.some((row, index) => row.viewer_page !== index + 1)) throw new Error("校订稿物理页缺失或重复");
  const sha256 = fingerprint(input);
  const dry = values["dry-run"] ?? false;
  const result = await textbookTransaction(dry, async tx => {
    const editionId = await validatePages(tx, input);
    return dry ? { status: "validated", readbackVerified: false } : storeTranscripts(tx, input, editionId, sha256);
  });
  console.log(JSON.stringify({
    ...result, bookId: input.book_id, editionKey: input.edition_key,
    batchSha256: sha256, sectionBatchSha256: input.section_batch_sha256,
    pages: input.pages.length, confirmedPages: input.pages.filter(row => row.status === "confirmed").length,
    pagesNeedingReview: input.pages.filter(row => row.status === "needs_review").map(row => row.viewer_page),
  }, null, 2));
}

try {
  await main();
} catch (error) {
  reportTextbookFailure(error, "教材校订稿");
}
