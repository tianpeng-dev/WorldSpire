import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import stableStringify from "fast-json-stable-stringify";
import { z } from "zod";

const text = z.string().refine(value => value.isWellFormed() && !value.includes("\0"), "需要有效的 PostgreSQL UTF-8 文本");
const label = text.pipe(z.string().trim().min(1).max(500));
export const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
const nonnegative = z.int().min(0).max(2_147_483_647);
const positive = nonnegative.min(1);
const confidence = z.number().min(0).max(100);
const sourceUrl = z.url().refine(value => {
  const url = new URL(value);
  if (url.username || url.password) return false;
  if (url.protocol === "file:") return !url.hostname && !url.search && url.pathname.startsWith("/");
  return ["http:", "https:"].includes(url.protocol);
}, "来源地址需要 HTTP、HTTPS 或本机文件，且不得包含凭据");

const editionSchema = z.strictObject({
  book_id: identifier,
  title: label,
  series: label,
  publisher: label,
  grade: z.int().min(0).max(12),
  volume: label,
  edition_key: identifier,
  edition_label: label,
  isbn: z.string().regex(/^(?:\d{9}[\dX]|\d{13})$/).nullable(),
  source_url: sourceUrl,
  source_sha256: hash,
  page_count: positive,
});

const region = z.tuple([nonnegative, nonnegative, nonnegative, nonnegative]);
const word = z.strictObject({ word_num: positive, bbox: region, confidence, text });
const line = z.strictObject({
  block_num: positive,
  paragraph_num: positive,
  line_num: positive,
  bbox: region,
  words: z.array(word),
});
const pageSchema = z.strictObject({
  schema_version: z.literal(1),
  page_key: label,
  book_id: identifier,
  viewer_page: positive,
  pdf_page: positive,
  printed_page_label: label.nullable(),
  source: z.strictObject({
    file: z.string().regex(/^pages\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
    source_url: sourceUrl,
    sha256: hash,
    bytes: positive,
    width_px: positive,
    height_px: positive,
  }),
  ocr: z.strictObject({
    engine: z.literal("tesseract"),
    engine_version: label,
    languages: z.array(label).min(1),
    page_segmentation_mode: nonnegative,
    diagnostics: text,
    raw_tsv: text.pipe(z.string().min(1)),
    raw_text: text,
    lines: z.array(line),
    word_count: nonnegative,
    low_confidence_word_count: nonnegative,
    mean_word_confidence: confidence.nullable(),
  }),
});

export type Edition = z.infer<typeof editionSchema>;
export type Page = z.infer<typeof pageSchema>;
export type ImportMode = "sample" | "complete";

export function sha256(data: string) {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

export function fingerprint(value: unknown) {
  return sha256(stableStringify(value));
}

export async function readUtf8(path: string) {
  return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
}

export function parseRecord<T>(contents: string, schema: z.ZodType<T>, location: string): T {
  let input: unknown;
  try {
    input = JSON.parse(contents);
  } catch (cause) {
    throw new Error(`${location} 的 JSON 无效`, { cause });
  }
  const result = schema.safeParse(input);
  if (!result.success) {
    const details = result.error.issues.map(issue => `${issue.path.join(".")} (${issue.code})`);
    throw new Error(`${location} 字段无效：${details.join("、")}`);
  }
  return result.data;
}

async function digestFile(path: string) {
  const digest = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: digest.digest("hex"), bytes };
}

function validateRegion([x, y, width, height]: z.infer<typeof region>, page: Page) {
  return x + width <= page.source.width_px && y + height <= page.source.height_px;
}

function blocksForPage(page: Page) {
  const ocr = page.ocr;
  const lines = ocr.lines;
  const blocks = [];
  const pageText = [];
  let totalConfidence = 0;
  let wordCount = 0;
  let lowConfidence = 0;

  for (const [index, entry] of lines.entries()) {
    const previous = lines[index - 1];
    if (previous && (entry.block_num - previous.block_num || entry.paragraph_num - previous.paragraph_num || entry.line_num - previous.line_num) <= 0) {
      throw new Error(`第 ${page.viewer_page} 页的 OCR 行编号未严格递增`);
    }
    if (!validateRegion(entry.bbox, page)) throw new Error(`第 ${page.viewer_page} 页的 OCR 行超出原图范围`);

    const rawText = entry.words.map(item => item.text).join(" ");
    pageText.push(rawText);
    let lineConfidence = 0;
    let lineWords = 0;
    for (const [wordIndex, item] of entry.words.entries()) {
      if (item.word_num <= (entry.words[wordIndex - 1]?.word_num ?? 0) || !validateRegion(item.bbox, page)) {
        throw new Error(`第 ${page.viewer_page} 页的 OCR 词序或坐标无效`);
      }
      if (!item.text.trim()) continue;
      lineWords++;
      lineConfidence += item.confidence;
      if (item.confidence < 70) lowConfidence++;
    }
    wordCount += lineWords;
    totalConfidence += lineConfidence;
    if (!lineWords) continue;
    if (entry.bbox[2] === 0 || entry.bbox[3] === 0) throw new Error(`第 ${page.viewer_page} 页的有文本 OCR 行尺寸无效`);

    blocks.push({
      viewerPage: page.viewer_page,
      readingOrder: index + 1,
      region: entry.bbox,
      rawText,
      normalizedText: rawText.normalize("NFC").trim().replace(/\s+/gu, " "),
      textSha256: sha256(rawText),
      confidence: lineConfidence / lineWords,
    });
  }
  const statedMean = ocr.mean_word_confidence;
  const meanMatches = wordCount === 0 ? statedMean === null : statedMean !== null && Math.abs(statedMean - totalConfidence / wordCount) <= 0.000001;
  if (!meanMatches || ocr.word_count !== wordCount || ocr.low_confidence_word_count !== lowConfidence || ocr.raw_text !== pageText.join("\n")) {
    throw new Error(`第 ${page.viewer_page} 页的 OCR 文本或词数与识别明细不一致`);
  }
  return blocks;
}

export async function loadBatch(paths: { edition: string; input: string; sourcePdf: string; sourceRoot: string }, mode: ImportMode) {
  const [editionJson, pageJsonl, original, sourceRoot] = await Promise.all([
    readUtf8(paths.edition), readUtf8(paths.input), digestFile(paths.sourcePdf), realpath(paths.sourceRoot),
  ]);
  const edition = parseRecord(editionJson, editionSchema, "册次清单");
  if (edition.source_sha256 !== original.sha256) throw new Error("整册原件 SHA-256 与册次清单不一致");
  const editionUrl = new URL(edition.source_url);
  const local = editionUrl.protocol === "file:";
  if (local && (editionUrl.hash || await realpath(fileURLToPath(editionUrl)) !== await realpath(paths.sourcePdf))) {
    throw new Error("本机来源地址与指定 PDF 原件不符");
  }

  const rows = pageJsonl.split(/\r?\n/u);
  if (rows.at(-1) === "") rows.pop();
  const pages = rows.map((row, index) => parseRecord(row, pageSchema, `JSONL 第 ${index + 1} 行`));
  if (!pages.length || (mode === "complete" && pages.length !== edition.page_count)) {
    throw new Error(`导入页数无效，清单登记 ${edition.page_count} 页，实际提供 ${pages.length} 页`);
  }

  const seenPdfPages = new Set<number>();
  const seenKeys = new Set<string>();
  const blocks = [];
  for (const [index, page] of pages.entries()) {
    if (page.book_id !== edition.book_id || page.viewer_page <= (pages[index - 1]?.viewer_page ?? 0)
        || page.viewer_page > edition.page_count || page.pdf_page > edition.page_count
        || seenPdfPages.has(page.pdf_page) || seenKeys.has(page.page_key)) {
      throw new Error(`JSONL 第 ${index + 1} 行的书号、页序或页面标识无效`);
    }
    seenPdfPages.add(page.pdf_page);
    seenKeys.add(page.page_key);
    const pageUrl = new URL(page.source.source_url);
    if (local || pageUrl.protocol === "file:") {
      const expected = new URL(editionUrl);
      expected.hash = "page=" + page.pdf_page;
      if (!local || pageUrl.href !== expected.href) throw new Error("本机来源页码与原始 PDF 不符");
    }
    const imagePath = await realpath(resolve(sourceRoot, page.source.file));
    const imageRelativePath = relative(sourceRoot, imagePath);
    if (isAbsolute(imageRelativePath) || imageRelativePath === ".." || imageRelativePath.startsWith(`..${sep}`)) {
      throw new Error(`第 ${page.viewer_page} 页的原图位于教材目录之外`);
    }
    const image = await digestFile(imagePath);
    if (image.sha256 !== page.source.sha256 || image.bytes !== page.source.bytes) {
      throw new Error(`第 ${page.viewer_page} 页的原图大小或 SHA-256 与提取记录不一致`);
    }
    blocks.push(...blocksForPage(page));
  }

  const formatVersion = 1;
  const sha256 = fingerprint({ formatVersion, mode, edition, pages, blocks });
  return { formatVersion, mode, edition, pages, blocks, sha256 };
}

export type Batch = Awaited<ReturnType<typeof loadBatch>>;
