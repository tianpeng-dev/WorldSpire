import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import {
  textbookBatchPages,
  textbookBooks,
  textbookEditions,
  textbookImportBatches,
  textbookOcrBlocks,
  textbookPages,
  type TextbookStorageEvidence,
} from "../../src/lib/db/textbook-schema";
import { fingerprint, type Batch } from "./input";

export type Destination = { target: "local"; evidence: null } | { target: "remote"; evidence: TextbookStorageEvidence };

function* chunks<T>(rows: T[]) {
  for (let start = 0; start < rows.length; start += 500) yield rows.slice(start, start + 500);
}

export function summarize(batch: Batch) {
  const blocksPerPage = new Map<number, number>();
  for (const block of batch.blocks) {
    blocksPerPage.set(block.viewerPage, (blocksPerPage.get(block.viewerPage) ?? 0) + 1);
  }
  return {
    bookId: batch.edition.book_id,
    editionKey: batch.edition.edition_key,
    batchSha256: batch.sha256,
    mode: batch.mode,
    expectedPages: batch.edition.page_count,
    pages: batch.pages.length,
    blocks: batch.blocks.length,
    pagesWithoutRecognizedText: batch.pages.filter(page => !page.ocr.word_count).map(page => page.viewer_page),
    pageCounts: batch.pages.map(page => ({
      viewerPage: page.viewer_page,
      pdfPage: page.pdf_page,
      blocks: blocksPerPage.get(page.viewer_page) ?? 0,
      words: page.ocr.word_count,
      lowConfidenceWords: page.ocr.low_confidence_word_count,
    })),
  };
}

export async function stageBatch(pool: Pool, batch: Batch, destination: Destination) {
  const db = drizzle(pool);
  return db.transaction(async tx => {
    const input = batch.edition;
    const book = {
      id: input.book_id,
      title: input.title,
      series: input.series,
      publisher: input.publisher,
      grade: input.grade,
      volume: input.volume,
    };
    await tx.insert(textbookBooks).values(book).onConflictDoNothing({ target: textbookBooks.id });
    const [storedBook] = await tx.select().from(textbookBooks).where(eq(textbookBooks.id, book.id)).for("update");
    if (fingerprint(storedBook) !== fingerprint(book)) throw new Error(`书号 ${book.id} 已登记不同的书目资料`);

    const edition = {
      bookId: book.id,
      editionKey: input.edition_key,
      label: input.edition_label,
      isbn: input.isbn,
      sourceUrl: input.source_url,
      sourceSha256: input.source_sha256,
      pageCount: input.page_count,
    };
    const editionKey = [textbookEditions.bookId, textbookEditions.editionKey];
    await tx.insert(textbookEditions).values(edition).onConflictDoNothing({ target: editionKey });
    const [storedEdition] = await tx.select().from(textbookEditions).where(and(
      eq(textbookEditions.bookId, book.id), eq(textbookEditions.editionKey, edition.editionKey),
    ));
    const { id: editionId, ...editionData } = storedEdition;
    if (fingerprint(editionData) !== fingerprint(edition)) throw new Error(`版次 ${edition.editionKey} 已登记不同的原件或版次资料`);

    const batchKey = { editionId, batchSha256: batch.sha256 };
    const batchRows = await tx.insert(textbookImportBatches).values({
      editionId,
      sha256: batch.sha256,
      formatVersion: batch.formatVersion,
      mode: batch.mode,
      target: destination.target,
      storageEvidence: destination.evidence,
      pageCount: batch.pages.length,
      blockCount: batch.blocks.length,
    }).onConflictDoNothing({ target: [textbookImportBatches.editionId, textbookImportBatches.sha256] }).returning({ sha256: textbookImportBatches.sha256 });

    const inserted = batchRows.length === 1;
    if (inserted) {
      const sourcePages = batch.pages.map(page => ({
        editionId,
        pageKey: page.page_key,
        viewerPage: page.viewer_page,
        pdfPage: page.pdf_page,
        imageFile: page.source.file,
        imageUrl: page.source.source_url,
        imageSha256: page.source.sha256,
        imageBytes: page.source.bytes,
        width: page.source.width_px,
        height: page.source.height_px,
      }));
      for (const rows of chunks(sourcePages)) {
        await tx.insert(textbookPages).values(rows).onConflictDoNothing({ target: [textbookPages.editionId, textbookPages.viewerPage] });
      }
      for (const pages of chunks(batch.pages)) {
        await tx.insert(textbookBatchPages).values(pages.map(page => ({
          ...batchKey,
          viewerPage: page.viewer_page,
          printedPageLabel: page.printed_page_label,
          ocr: page.ocr,
        })));
      }
      for (const blocks of chunks(batch.blocks)) {
        await tx.insert(textbookOcrBlocks).values(blocks.map(block => ({ ...batchKey, ...block })));
      }
    }

    const [storedBatch] = await tx.select().from(textbookImportBatches).where(and(
      eq(textbookImportBatches.editionId, editionId), eq(textbookImportBatches.sha256, batch.sha256),
    ));
    const rows = await tx.select().from(textbookBatchPages).innerJoin(textbookPages, and(
      eq(textbookBatchPages.editionId, textbookPages.editionId), eq(textbookBatchPages.viewerPage, textbookPages.viewerPage),
    )).where(and(eq(textbookBatchPages.editionId, editionId), eq(textbookBatchPages.batchSha256, batch.sha256)))
      .orderBy(textbookBatchPages.viewerPage);
    const storedBlocks = await tx.select().from(textbookOcrBlocks).where(and(
      eq(textbookOcrBlocks.editionId, editionId), eq(textbookOcrBlocks.batchSha256, batch.sha256),
    )).orderBy(textbookOcrBlocks.viewerPage, textbookOcrBlocks.readingOrder);
    const pages = rows.map(({ pages: page, batch_pages: batchPage }) => ({
      schema_version: storedBatch.formatVersion,
      page_key: page.pageKey,
      book_id: storedEdition.bookId,
      viewer_page: page.viewerPage,
      pdf_page: page.pdfPage,
      printed_page_label: batchPage.printedPageLabel,
      source: {
        file: page.imageFile,
        source_url: page.imageUrl,
        sha256: page.imageSha256,
        bytes: page.imageBytes,
        width_px: page.width,
        height_px: page.height,
      },
      ocr: batchPage.ocr,
    }));
    const blocks = storedBlocks.map(({ editionId: _editionId, batchSha256: _batchSha256, ...block }) => block);
    if (storedBatch.target !== destination.target || storedBatch.pageCount !== pages.length || storedBatch.blockCount !== blocks.length
        || fingerprint({ formatVersion: storedBatch.formatVersion, mode: storedBatch.mode, edition: input, pages, blocks }) !== batch.sha256) {
      throw new Error(`批次 ${batch.sha256} 的回读结果与输入不一致，事务已取消`);
    }

    return { status: inserted ? "imported" : "already_imported", target: storedBatch.target, readbackVerified: true, ...summarize(batch) };
  });
}
