import { sql } from "drizzle-orm";
import {
  check,
  doublePrecision,
  foreignKey,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const textbookPrivate = pgSchema("textbook_private");

export const textbookBooks = textbookPrivate.table("books", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  series: text("series").notNull(),
  publisher: text("publisher").notNull(),
  grade: integer("grade").notNull(),
  volume: text("volume").notNull(),
}, (table) => [
  check("books_grade_check", sql`${table.grade} between 1 and 12`),
]).enableRLS();

export const textbookEditions = textbookPrivate.table("editions", {
  id: uuid("id").primaryKey().defaultRandom(),
  bookId: text("book_id").notNull().references(() => textbookBooks.id),
  editionKey: text("edition_key").notNull(),
  label: text("label").notNull(),
  isbn: text("isbn"),
  sourceUrl: text("source_url").notNull(),
  sourceSha256: text("source_sha256").notNull(),
  pageCount: integer("page_count").notNull(),
}, (table) => [
  unique("editions_book_key_unique").on(table.bookId, table.editionKey),
  check("editions_source_hash_check", sql`${table.sourceSha256} ~ '^[0-9a-f]{64}$'`),
  check("editions_page_count_check", sql`${table.pageCount} > 0`),
]).enableRLS();

export const textbookPages = textbookPrivate.table("pages", {
  editionId: uuid("edition_id").notNull().references(() => textbookEditions.id),
  pageKey: text("page_key").notNull(),
  viewerPage: integer("viewer_page").notNull(),
  pdfPage: integer("pdf_page").notNull(),
  imageFile: text("image_file").notNull(),
  imageUrl: text("image_url").notNull(),
  imageSha256: text("image_sha256").notNull(),
  imageBytes: integer("image_bytes").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
}, (table) => [
  primaryKey({ columns: [table.editionId, table.viewerPage] }),
  unique("pages_edition_key_unique").on(table.editionId, table.pageKey),
  unique("pages_edition_pdf_page_unique").on(table.editionId, table.pdfPage),
  check("pages_values_check", sql`${table.viewerPage} > 0 and ${table.pdfPage} > 0 and ${table.imageBytes} > 0 and ${table.width} > 0 and ${table.height} > 0`),
  check("pages_image_hash_check", sql`${table.imageSha256} ~ '^[0-9a-f]{64}$'`),
]).enableRLS();

export type TextbookStorageEvidence = {
  scope: "restricted_remote_storage";
  reference: string;
  approved_by: string;
  approved_at: string;
  expires_at: string;
  destination: string;
  book_id: string;
  edition_key: string;
  source_sha256: string;
};

export const textbookImportBatches = textbookPrivate.table("import_batches", {
  editionId: uuid("edition_id").notNull().references(() => textbookEditions.id),
  sha256: text("sha256").notNull(),
  formatVersion: integer("format_version").notNull(),
  mode: text("mode", { enum: ["sample", "complete"] }).notNull(),
  target: text("target", { enum: ["local", "remote"] }).notNull(),
  storageEvidence: jsonb("storage_evidence").$type<TextbookStorageEvidence>(),
  pageCount: integer("page_count").notNull(),
  blockCount: integer("block_count").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.editionId, table.sha256] }),
  check("import_batches_values_check", sql`${table.formatVersion} > 0 and ${table.mode} in ('sample', 'complete') and ${table.pageCount} > 0 and ${table.blockCount} >= 0`),
  check("import_batches_hash_check", sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
  check("import_batches_storage_check", sql`(${table.target} = 'local' and ${table.storageEvidence} is null) or (${table.target} = 'remote' and jsonb_typeof(${table.storageEvidence}) is not distinct from 'object' and (${table.storageEvidence} ->> 'scope') is not distinct from 'restricted_remote_storage')`),
]).enableRLS();

export const textbookBatchPages = textbookPrivate.table("batch_pages", {
  editionId: uuid("edition_id").notNull(),
  batchSha256: text("batch_sha256").notNull(),
  viewerPage: integer("viewer_page").notNull(),
  printedPageLabel: text("printed_page_label"),
  ocr: jsonb("ocr").notNull(),
}, (table) => [
  primaryKey({ columns: [table.editionId, table.batchSha256, table.viewerPage] }),
  foreignKey({ name: "batch_pages_batch_fk", columns: [table.editionId, table.batchSha256], foreignColumns: [textbookImportBatches.editionId, textbookImportBatches.sha256] }),
  foreignKey({ name: "batch_pages_page_fk", columns: [table.editionId, table.viewerPage], foreignColumns: [textbookPages.editionId, textbookPages.viewerPage] }),
  check("batch_pages_ocr_check", sql`jsonb_typeof(${table.ocr}) = 'object'`),
]).enableRLS();

export const textbookOcrBlocks = textbookPrivate.table("ocr_blocks", {
  editionId: uuid("edition_id").notNull(),
  batchSha256: text("batch_sha256").notNull(),
  viewerPage: integer("viewer_page").notNull(),
  readingOrder: integer("reading_order").notNull(),
  region: integer("region").array().notNull(),
  rawText: text("raw_text").notNull(),
  normalizedText: text("normalized_text").notNull(),
  textSha256: text("text_sha256").notNull(),
  confidence: doublePrecision("confidence").notNull(),
}, (table) => [
  primaryKey({ columns: [table.editionId, table.batchSha256, table.viewerPage, table.readingOrder] }),
  foreignKey({ name: "ocr_blocks_batch_page_fk", columns: [table.editionId, table.batchSha256, table.viewerPage], foreignColumns: [textbookBatchPages.editionId, textbookBatchPages.batchSha256, textbookBatchPages.viewerPage] }),
  check("ocr_blocks_values_check", sql`${table.readingOrder} > 0 and ${table.confidence} between 0 and 100 and ${table.rawText} <> '' and ${table.normalizedText} <> ''`),
  check("ocr_blocks_region_check", sql`array_ndims(${table.region}) is not distinct from 1 and array_lower(${table.region}, 1) is not distinct from 1 and cardinality(${table.region}) = 4 and array_position(${table.region}, null) is null and ${table.region}[1] >= 0 and ${table.region}[2] >= 0 and ${table.region}[3] > 0 and ${table.region}[4] > 0`),
  check("ocr_blocks_text_hash_check", sql`${table.textSha256} ~ '^[0-9a-f]{64}$'`),
]).enableRLS();
