import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { textbookImportBatches, textbookPages, textbookPrivate } from "./textbook-schema";

export const textbookSectionKinds = ["front_matter", "unit", "lesson", "review", "appendix", "back_matter"] as const;
export const textbookPageAuditStatuses = ["confirmed", "needs_review"] as const;
export const textbookSectionEvidenceKinds = ["ocr", "contents", "page_header", "page_layout", "page_sequence", "manual"] as const;

export type TextbookSectionEvidence = {
  kind: typeof textbookSectionEvidenceKinds[number];
  viewer_page: number;
  block_order: number | null;
};

export const textbookSectionBatches = textbookPrivate.table("section_import_batches", {
  editionId: uuid("edition_id").notNull(),
  sha256: text("sha256").notNull(),
  ocrBatchSha256: text("ocr_batch_sha256").notNull(),
  formatVersion: integer("format_version").notNull(),
  sectionCount: integer("section_count").notNull(),
  pageCount: integer("page_count").notNull(),
  linkCount: integer("link_count").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.editionId, table.sha256], name: "section_import_batches_pk" }),
  foreignKey({ name: "section_import_batches_ocr_fk", columns: [table.editionId, table.ocrBatchSha256], foreignColumns: [textbookImportBatches.editionId, textbookImportBatches.sha256] }),
  check("section_import_batches_sha_check", sql`${table.sha256} ~ '^[0-9a-f]{64}$'`),
  check("section_import_batches_counts_check", sql`${table.formatVersion} > 0 and ${table.sectionCount} > 0 and ${table.pageCount} > 0 and ${table.linkCount} >= 0`),
]).enableRLS();

export const textbookSections = textbookPrivate.table("sections", {
  editionId: uuid("edition_id").notNull(),
  batchSha256: text("batch_sha256").notNull(),
  key: text("section_key").notNull(),
  parentKey: text("parent_key"),
  kind: text("kind", { enum: textbookSectionKinds }).notNull(),
  position: integer("position").notNull(),
  title: text("title").notNull(),
}, table => [
  primaryKey({ columns: [table.editionId, table.batchSha256, table.key], name: "sections_pk" }),
  unique("sections_sibling_position_unique").on(table.editionId, table.batchSha256, table.parentKey, table.position).nullsNotDistinct(),
  foreignKey({ name: "sections_batch_fk", columns: [table.editionId, table.batchSha256], foreignColumns: [textbookSectionBatches.editionId, textbookSectionBatches.sha256] }),
  foreignKey({ name: "sections_parent_fk", columns: [table.editionId, table.batchSha256, table.parentKey], foreignColumns: [table.editionId, table.batchSha256, table.key] }),
  check("sections_kind_check", sql`${table.kind} in ('front_matter', 'unit', 'lesson', 'review', 'appendix', 'back_matter')`),
  check("sections_parent_check", sql`(${table.parentKey} is null and ${table.kind} <> 'lesson') or (${table.parentKey} is not null and ${table.parentKey} <> ${table.key} and ${table.kind} in ('lesson', 'review'))`),
  check("sections_values_check", sql`${table.position} > 0 and length(btrim(${table.title})) > 0`),
]).enableRLS();

export const textbookSectionPageAudits = textbookPrivate.table("section_page_audits", {
  editionId: uuid("edition_id").notNull(),
  batchSha256: text("batch_sha256").notNull(),
  viewerPage: integer("viewer_page").notNull(),
  printedPageLabel: text("printed_page_label"),
  status: text("status", { enum: textbookPageAuditStatuses }).notNull(),
  evidence: jsonb("evidence").$type<TextbookSectionEvidence[]>().notNull(),
}, table => [
  primaryKey({ columns: [table.editionId, table.batchSha256, table.viewerPage], name: "section_page_audits_pk" }),
  foreignKey({ name: "section_page_audits_batch_fk", columns: [table.editionId, table.batchSha256], foreignColumns: [textbookSectionBatches.editionId, textbookSectionBatches.sha256] }),
  foreignKey({ name: "section_page_audits_page_fk", columns: [table.editionId, table.viewerPage], foreignColumns: [textbookPages.editionId, textbookPages.viewerPage] }),
  check("section_page_audits_status_check", sql`${table.status} in ('confirmed', 'needs_review')`),
  check("section_page_audits_evidence_check", sql`case when jsonb_typeof(${table.evidence}) = 'array' then jsonb_array_length(${table.evidence}) > 0 else false end`),
]).enableRLS();

export const textbookPageSections = textbookPrivate.table("page_sections", {
  editionId: uuid("edition_id").notNull(),
  batchSha256: text("batch_sha256").notNull(),
  viewerPage: integer("viewer_page").notNull(),
  sectionKey: text("section_key").notNull(),
}, table => [
  primaryKey({ columns: [table.editionId, table.batchSha256, table.viewerPage, table.sectionKey], name: "page_sections_pk" }),
  foreignKey({ name: "page_sections_audit_fk", columns: [table.editionId, table.batchSha256, table.viewerPage], foreignColumns: [textbookSectionPageAudits.editionId, textbookSectionPageAudits.batchSha256, textbookSectionPageAudits.viewerPage] }),
  foreignKey({ name: "page_sections_section_fk", columns: [table.editionId, table.batchSha256, table.sectionKey], foreignColumns: [textbookSections.editionId, textbookSections.batchSha256, textbookSections.key] }),
  index("page_sections_section_lookup_idx").on(table.editionId, table.batchSha256, table.sectionKey, table.viewerPage),
]).enableRLS();

export const textbookTranscriptBatches = textbookPrivate.table("transcript_batches", {
  editionId: uuid("edition_id").notNull(),
  sha256: text("sha256").notNull(),
  sectionBatchSha256: text("section_batch_sha256").notNull(),
  pageCount: integer("page_count").notNull(),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.editionId, table.sha256], name: "transcript_batches_pk" }),
  unique("transcript_batches_section_key").on(table.editionId, table.sha256, table.sectionBatchSha256),
  foreignKey({ name: "transcript_batches_sections_fk", columns: [table.editionId, table.sectionBatchSha256], foreignColumns: [textbookSectionBatches.editionId, textbookSectionBatches.sha256] }),
  check("transcript_batches_sha_check", sql`${table.sha256} ~ '^[0-9a-f]{64}$' and ${table.pageCount} > 0`),
]).enableRLS();

export const textbookPageTranscripts = textbookPrivate.table("page_transcripts", {
  editionId: uuid("edition_id").notNull(),
  batchSha256: text("batch_sha256").notNull(),
  sectionBatchSha256: text("section_batch_sha256").notNull(),
  viewerPage: integer("viewer_page").notNull(),
  text: text("text").notNull(),
  status: text("status", { enum: textbookPageAuditStatuses }).notNull(),
  issues: jsonb("issues").$type<string[]>().notNull(),
}, table => [
  primaryKey({ columns: [table.editionId, table.batchSha256, table.viewerPage], name: "page_transcripts_pk" }),
  foreignKey({ name: "page_transcripts_batch_fk", columns: [table.editionId, table.batchSha256, table.sectionBatchSha256], foreignColumns: [textbookTranscriptBatches.editionId, textbookTranscriptBatches.sha256, textbookTranscriptBatches.sectionBatchSha256] }),
  foreignKey({ name: "page_transcripts_section_page_fk", columns: [table.editionId, table.sectionBatchSha256, table.viewerPage], foreignColumns: [textbookSectionPageAudits.editionId, textbookSectionPageAudits.batchSha256, textbookSectionPageAudits.viewerPage] }),
  check("page_transcripts_status_check", sql`case
    when jsonb_typeof(${table.issues}) <> 'array' then false
    when ${table.status} = 'confirmed' then jsonb_array_length(${table.issues}) = 0
    when ${table.status} = 'needs_review' then jsonb_array_length(${table.issues}) > 0
    else false end`),
]).enableRLS();
