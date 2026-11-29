CREATE SCHEMA "textbook_private";
--> statement-breakpoint
CREATE TABLE "textbook_private"."batch_pages" (
	"edition_id" uuid NOT NULL,
	"batch_sha256" text NOT NULL,
	"viewer_page" integer NOT NULL,
	"printed_page_label" text,
	"ocr" jsonb NOT NULL,
	CONSTRAINT "batch_pages_edition_id_batch_sha256_viewer_page_pk" PRIMARY KEY("edition_id","batch_sha256","viewer_page"),
	CONSTRAINT "batch_pages_ocr_check" CHECK (jsonb_typeof("textbook_private"."batch_pages"."ocr") = 'object')
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."batch_pages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."books" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"series" text NOT NULL,
	"publisher" text NOT NULL,
	"grade" integer NOT NULL,
	"volume" text NOT NULL,
	CONSTRAINT "books_grade_check" CHECK ("textbook_private"."books"."grade" between 1 and 12)
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."books" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."editions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"book_id" text NOT NULL,
	"edition_key" text NOT NULL,
	"label" text NOT NULL,
	"isbn" text,
	"source_url" text NOT NULL,
	"source_sha256" text NOT NULL,
	"page_count" integer NOT NULL,
	CONSTRAINT "editions_book_key_unique" UNIQUE("book_id","edition_key"),
	CONSTRAINT "editions_source_hash_check" CHECK ("textbook_private"."editions"."source_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "editions_page_count_check" CHECK ("textbook_private"."editions"."page_count" > 0)
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."editions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."import_batches" (
	"edition_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"format_version" integer NOT NULL,
	"mode" text NOT NULL,
	"target" text NOT NULL,
	"storage_evidence" jsonb,
	"page_count" integer NOT NULL,
	"block_count" integer NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_batches_edition_id_sha256_pk" PRIMARY KEY("edition_id","sha256"),
	CONSTRAINT "import_batches_values_check" CHECK ("textbook_private"."import_batches"."format_version" > 0 and "textbook_private"."import_batches"."mode" in ('sample', 'complete') and "textbook_private"."import_batches"."page_count" > 0 and "textbook_private"."import_batches"."block_count" >= 0),
	CONSTRAINT "import_batches_hash_check" CHECK ("textbook_private"."import_batches"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "import_batches_storage_check" CHECK (("textbook_private"."import_batches"."target" = 'local' and "textbook_private"."import_batches"."storage_evidence" is null) or ("textbook_private"."import_batches"."target" = 'remote' and jsonb_typeof("textbook_private"."import_batches"."storage_evidence") is not distinct from 'object' and ("textbook_private"."import_batches"."storage_evidence" ->> 'scope') is not distinct from 'restricted_remote_storage'))
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."import_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."ocr_blocks" (
	"edition_id" uuid NOT NULL,
	"batch_sha256" text NOT NULL,
	"viewer_page" integer NOT NULL,
	"reading_order" integer NOT NULL,
	"region" integer[] NOT NULL,
	"raw_text" text NOT NULL,
	"normalized_text" text NOT NULL,
	"text_sha256" text NOT NULL,
	"confidence" double precision NOT NULL,
	CONSTRAINT "ocr_blocks_edition_id_batch_sha256_viewer_page_reading_order_pk" PRIMARY KEY("edition_id","batch_sha256","viewer_page","reading_order"),
	CONSTRAINT "ocr_blocks_values_check" CHECK ("textbook_private"."ocr_blocks"."reading_order" > 0 and "textbook_private"."ocr_blocks"."confidence" between 0 and 100 and "textbook_private"."ocr_blocks"."raw_text" <> '' and "textbook_private"."ocr_blocks"."normalized_text" <> ''),
	CONSTRAINT "ocr_blocks_region_check" CHECK (array_ndims("textbook_private"."ocr_blocks"."region") is not distinct from 1 and array_lower("textbook_private"."ocr_blocks"."region", 1) is not distinct from 1 and cardinality("textbook_private"."ocr_blocks"."region") = 4 and array_position("textbook_private"."ocr_blocks"."region", null) is null and "textbook_private"."ocr_blocks"."region"[1] >= 0 and "textbook_private"."ocr_blocks"."region"[2] >= 0 and "textbook_private"."ocr_blocks"."region"[3] > 0 and "textbook_private"."ocr_blocks"."region"[4] > 0),
	CONSTRAINT "ocr_blocks_text_hash_check" CHECK ("textbook_private"."ocr_blocks"."text_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."ocr_blocks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."pages" (
	"edition_id" uuid NOT NULL,
	"page_key" text NOT NULL,
	"viewer_page" integer NOT NULL,
	"pdf_page" integer NOT NULL,
	"image_file" text NOT NULL,
	"image_url" text NOT NULL,
	"image_sha256" text NOT NULL,
	"image_bytes" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	CONSTRAINT "pages_edition_id_viewer_page_pk" PRIMARY KEY("edition_id","viewer_page"),
	CONSTRAINT "pages_edition_key_unique" UNIQUE("edition_id","page_key"),
	CONSTRAINT "pages_edition_pdf_page_unique" UNIQUE("edition_id","pdf_page"),
	CONSTRAINT "pages_values_check" CHECK ("textbook_private"."pages"."viewer_page" > 0 and "textbook_private"."pages"."pdf_page" > 0 and "textbook_private"."pages"."image_bytes" > 0 and "textbook_private"."pages"."width" > 0 and "textbook_private"."pages"."height" > 0),
	CONSTRAINT "pages_image_hash_check" CHECK ("textbook_private"."pages"."image_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."pages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "textbook_private"."batch_pages" ADD CONSTRAINT "batch_pages_batch_fk" FOREIGN KEY ("edition_id","batch_sha256") REFERENCES "textbook_private"."import_batches"("edition_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."batch_pages" ADD CONSTRAINT "batch_pages_page_fk" FOREIGN KEY ("edition_id","viewer_page") REFERENCES "textbook_private"."pages"("edition_id","viewer_page") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."editions" ADD CONSTRAINT "editions_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "textbook_private"."books"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."import_batches" ADD CONSTRAINT "import_batches_edition_id_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "textbook_private"."editions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."ocr_blocks" ADD CONSTRAINT "ocr_blocks_batch_page_fk" FOREIGN KEY ("edition_id","batch_sha256","viewer_page") REFERENCES "textbook_private"."batch_pages"("edition_id","batch_sha256","viewer_page") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."pages" ADD CONSTRAINT "pages_edition_id_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "textbook_private"."editions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
REVOKE ALL ON SCHEMA "textbook_private" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA "textbook_private" FROM PUBLIC;
