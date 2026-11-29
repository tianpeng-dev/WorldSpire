import argparse
import csv
import hashlib
import io
import json
import os
import re
import statistics
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit


TEXTBOOKS = Path(__file__).resolve().parents[1]
REPO = TEXTBOOKS.parents[1]
OUTPUT = REPO / ".scratch" / "commercial-upgrade" / "extracted"
LANGUAGES = ("chi_sim", "eng")
PSM = 3
LOW_CONFIDENCE = 70
TSV_COLUMNS = (
    "level page_num block_num par_num line_num word_num left top width height conf text"
).split()


@dataclass(frozen=True)
class SourcePage:
    book_id: str
    viewer_page: int
    pdf_page: int
    path: Path
    file: str
    source_url: str
    sha256: str
    size_bytes: int
    width_px: int
    height_px: int

    @property
    def key(self) -> str:
        return f"pep:{self.book_id}:{self.viewer_page}"


def unique_json_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate manifest key: {key}")
        result[key] = value
    return result


def reject_json_constant(value: str) -> None:
    raise ValueError(f"Invalid JSON constant: {value}")


def require_positive_integer(record: dict, field: str) -> int:
    value = record[field]
    if type(value) is not int or value < 1:
        raise ValueError(f"{field} must be a positive integer")
    return value


def load_book(directory: Path) -> list[SourcePage]:
    manifest_path = directory / "manifest.json"
    try:
        page_directory = directory / "pages"
        if any(path.is_symlink() for path in (directory, manifest_path, page_directory)):
            raise ValueError("Book directory, manifest and page directory must be local paths")

        manifest = json.loads(
            manifest_path.read_text(encoding="utf-8"),
            object_pairs_hook=unique_json_object,
            parse_constant=reject_json_constant,
        )
        if not isinstance(manifest, dict):
            raise ValueError("Manifest root must be an object")
        book_id = manifest["book_id"]
        if not isinstance(book_id, str) or not re.fullmatch(r"[0-9]+", book_id):
            raise ValueError("book_id must be a decimal string")
        if directory.name != f"pep-{book_id}":
            raise ValueError("book_id does not match the directory name")

        total = require_positive_integer(manifest, "total_pages")
        records = manifest["pages"]
        if not isinstance(records, list) or len(records) != total:
            raise ValueError("Manifest page list length does not match total_pages")
        pdf = manifest["pdf"]
        if not isinstance(pdf, dict) or require_positive_integer(pdf, "pages") != total:
            raise ValueError("Manifest PDF page count does not match total_pages")

        pages = []
        for sequence, record in enumerate(records, start=1):
            try:
                pages.append(load_page(directory, book_id, sequence, record))
            except (TypeError, ValueError, KeyError) as error:
                raise ValueError(f"Page entry {sequence}: {error}") from error

        expected = {page.path.name for page in pages}
        actual = {
            path.name for path in page_directory.iterdir() if path.suffix.lower() in {".jpg", ".jpeg"}
        }
        if actual != expected:
            raise ValueError(
                f"JPEG inventory mismatch. Missing={sorted(expected - actual)}, "
                f"unexpected={sorted(actual - expected)}"
            )
        return pages
    except (OSError, TypeError, ValueError, KeyError) as error:
        raise ValueError(f"{manifest_path}: {error}") from error


def load_page(directory: Path, book_id: str, sequence: int, record: dict) -> SourcePage:
    if not isinstance(record, dict):
        raise ValueError("Page entry must be an object")
    viewer_page = require_positive_integer(record, "viewer_page")
    pdf_page = require_positive_integer(record, "pdf_page")
    if viewer_page != sequence or pdf_page != sequence:
        raise ValueError("Viewer and PDF page sequences must be consecutive and start at 1")

    filename = record["file"]
    if filename != f"pages/{sequence:03d}.jpg":
        raise ValueError("file does not match the page image naming convention")
    path = directory / filename
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular local JPEG file: {filename}")

    sha256 = record["sha256"]
    if not isinstance(sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", sha256):
        raise ValueError("sha256 must contain 64 lowercase hexadecimal digits")
    source_url = record["source_url"]
    if not isinstance(source_url, str) or any(character.isspace() for character in source_url):
        raise ValueError("source_url must be an absolute HTTPS URL")
    parsed_url = urlsplit(source_url)
    if parsed_url.scheme != "https" or not parsed_url.hostname:
        raise ValueError("source_url must be an absolute HTTPS URL")

    return SourcePage(
        book_id=book_id,
        viewer_page=viewer_page,
        pdf_page=pdf_page,
        path=path,
        file=filename,
        source_url=source_url,
        sha256=sha256,
        size_bytes=require_positive_integer(record, "bytes"),
        width_px=require_positive_integer(record, "width_px"),
        height_px=require_positive_integer(record, "height_px"),
    )


def verified_image(page: SourcePage) -> bytes:
    image = page.path.read_bytes()
    if len(image) != page.size_bytes:
        raise ValueError(f"{page.key}: Expected {page.size_bytes} bytes, found {len(image)}")
    digest = hashlib.sha256(image).hexdigest()
    if digest != page.sha256:
        raise ValueError(f"{page.key}: SHA-256 mismatch; expected {page.sha256}, found {digest}")
    return image


def parse_tsv(raw_tsv: str, page: SourcePage) -> list[dict]:
    reader = csv.reader(
        io.StringIO(raw_tsv, newline=""), delimiter="\t", quoting=csv.QUOTE_NONE, strict=True,
    )
    if next(reader, None) != TSV_COLUMNS:
        raise ValueError("Unexpected Tesseract TSV header")

    lines = []
    block_num = paragraph_num = line_num = 0
    seen_page = False
    for row in reader:
        if len(row) != len(TSV_COLUMNS):
            raise ValueError(f"Tesseract TSV row {reader.line_num} has {len(row)} columns")
        level, image_num, block, paragraph, line, word, left, top, width, height = map(int, row[:10])
        confidence = float(row[10])
        bbox = [left, top, width, height]
        if image_num != 1 or min(bbox) < 0 or left + width > page.width_px or top + height > page.height_px:
            raise ValueError(f"Tesseract TSV row {reader.line_num} lies outside the source image")
        if level != 5 and (confidence != -1 or row[11]):
            raise ValueError(f"Tesseract TSV row {reader.line_num} has text or confidence outside a word")

        match level:
            case 1 if reader.line_num == 2:
                if bbox != [0, 0, page.width_px, page.height_px] or (block, paragraph, line, word) != (0, 0, 0, 0):
                    raise ValueError("Tesseract image dimensions or page row do not match the manifest")
                seen_page = True
            case 2 if seen_page and block > block_num and (paragraph, line, word) == (0, 0, 0):
                block_num, paragraph_num, line_num = block, 0, 0
            case 3 if block == block_num > 0 and paragraph > paragraph_num and (line, word) == (0, 0):
                paragraph_num, line_num = paragraph, 0
            case 4 if block == block_num > 0 and paragraph == paragraph_num > 0 and line > line_num and word == 0:
                line_num = line
                lines.append({
                    "block_num": block,
                    "paragraph_num": paragraph,
                    "line_num": line,
                    "bbox": bbox,
                    "words": [],
                })
            case 5 if (block, paragraph, line) == (block_num, paragraph_num, line_num) and line_num > 0:
                words = lines[-1]["words"]
                previous_word_num = words[-1]["word_num"] if words else 0
                if not 0 <= confidence <= 100 or word <= previous_word_num:
                    raise ValueError(f"Tesseract TSV row {reader.line_num} has invalid word metadata")
                words.append({"word_num": word, "bbox": bbox, "confidence": confidence, "text": row[11]})
            case _:
                raise ValueError(f"Unexpected hierarchy or ordering at Tesseract TSV row {reader.line_num}")
    if not seen_page:
        raise ValueError("Tesseract did not return an image record")
    return lines


def extract_page(page: SourcePage, engine_version: str, environment: dict[str, str]) -> dict:
    try:
        result = subprocess.run(
            ["tesseract", "stdin", "stdout", "-l", "+".join(LANGUAGES), "--psm", str(PSM), "tsv"],
            input=verified_image(page),
            capture_output=True,
            env=environment,
        )
        diagnostics = result.stderr.decode("utf-8")
        if result.returncode != 0:
            raise ValueError(f"Tesseract exited with status {result.returncode}: {diagnostics.strip()}")
        raw_tsv = result.stdout.decode("utf-8")
        lines = parse_tsv(raw_tsv, page)
    except (OSError, ValueError, csv.Error) as error:
        raise ValueError(f"{page.path}: {error}") from error

    confidences = [
        word["confidence"] for line in lines for word in line["words"] if word["text"].strip()
    ]
    return {
        "schema_version": 1,
        "page_key": page.key,
        "book_id": page.book_id,
        "viewer_page": page.viewer_page,
        "pdf_page": page.pdf_page,
        "printed_page_label": None,
        "source": {
            "file": page.file,
            "source_url": page.source_url,
            "sha256": page.sha256,
            "bytes": page.size_bytes,
            "width_px": page.width_px,
            "height_px": page.height_px,
        },
        "ocr": {
            "engine": "tesseract",
            "engine_version": engine_version,
            "languages": list(LANGUAGES),
            "page_segmentation_mode": PSM,
            "diagnostics": diagnostics,
            "raw_tsv": raw_tsv,
            "raw_text": "\n".join(" ".join(word["text"] for word in line["words"]) for line in lines),
            "lines": lines,
            "word_count": len(confidences),
            "low_confidence_word_count": sum(confidence < LOW_CONFIDENCE for confidence in confidences),
            "mean_word_confidence": round(statistics.fmean(confidences), 6) if confidences else None,
        },
    }


def tesseract_version() -> str:
    version = subprocess.check_output(["tesseract", "--version"], encoding="utf-8").splitlines()[0]
    languages = subprocess.check_output(["tesseract", "--list-langs"], encoding="utf-8").splitlines()
    missing = sorted(set(LANGUAGES).difference(languages))
    if missing:
        raise ValueError(f"Tesseract language data missing: {', '.join(missing)}")
    return version.removeprefix("tesseract ")


def write_book(output_path: Path, records: list[dict]) -> None:
    temporary_path = None
    try:
        with NamedTemporaryFile(
            mode="w", encoding="utf-8", newline="\n", prefix=f".{output_path.name}.",
            suffix=".part", dir=output_path.parent, delete=False,
        ) as stream:
            temporary_path = Path(stream.name)
            for record in records:
                stream.write(json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n")
        temporary_path.replace(output_path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract local PEP textbook pages into private JSONL files")
    parser.add_argument("--book-id", action="append", help="Book ID to process. Repeat to select multiple books.")
    parser.add_argument("--jobs", type=int, default=min(4, os.cpu_count() or 1), help="Maximum concurrent OCR processes")
    parser.add_argument("--validate-only", action="store_true", help="Validate manifests and image hashes without OCR")
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs must be a positive integer")

    directories = sorted(TEXTBOOKS.glob("pep-*"))
    if args.book_id:
        available = {directory.name.removeprefix("pep-"): directory for directory in directories}
        unknown = set(args.book_id).difference(available)
        if unknown:
            parser.error(f"Unknown local book IDs: {', '.join(sorted(unknown))}")
        directories = [available[book_id] for book_id in sorted(set(args.book_id))]
    if not directories:
        parser.error("No local PEP textbook manifests found")

    books = [load_book(directory) for directory in directories]
    if args.validate_only:
        for pages in books:
            for page in pages:
                verified_image(page)
            print(f"pep-{pages[0].book_id}: validated {len(pages)} page images", flush=True)
        return

    version = tesseract_version()
    if OUTPUT.resolve() != OUTPUT:
        raise ValueError(f"Extraction output must not use a symbolic link: {OUTPUT}")
    OUTPUT.mkdir(mode=0o700, parents=True, exist_ok=True)
    environment = {**os.environ, "OMP_THREAD_LIMIT": "1"}
    executor = ThreadPoolExecutor(max_workers=args.jobs)
    try:
        for pages in books:
            futures = [executor.submit(extract_page, page, version, environment) for page in pages]
            records = [future.result() for future in as_completed(futures)]
            records.sort(key=lambda record: record["viewer_page"])
            output = OUTPUT / f"pep-{pages[0].book_id}.jsonl"
            write_book(output, records)
            total_words = sum(record["ocr"]["word_count"] for record in records)
            print(f"{output.relative_to(REPO)}: {len(records)} pages, {total_words} recognized words", flush=True)
    finally:
        executor.shutdown(cancel_futures=True)


if __name__ == "__main__":
    main()
