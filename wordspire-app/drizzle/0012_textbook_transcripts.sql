CREATE TABLE "textbook_private"."page_transcripts" (
	"edition_id" uuid NOT NULL,
	"batch_sha256" text NOT NULL,
	"section_batch_sha256" text NOT NULL,
	"viewer_page" integer NOT NULL,
	"text" text NOT NULL,
	"status" text NOT NULL,
	"issues" jsonb NOT NULL,
	CONSTRAINT "page_transcripts_pk" PRIMARY KEY("edition_id","batch_sha256","viewer_page"),
	CONSTRAINT "page_transcripts_status_check" CHECK (case
    when jsonb_typeof("textbook_private"."page_transcripts"."issues") <> 'array' then false
    when "textbook_private"."page_transcripts"."status" = 'confirmed' then jsonb_array_length("textbook_private"."page_transcripts"."issues") = 0
    when "textbook_private"."page_transcripts"."status" = 'needs_review' then jsonb_array_length("textbook_private"."page_transcripts"."issues") > 0
    else false end)
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."page_transcripts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."transcript_batches" (
	"edition_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"section_batch_sha256" text NOT NULL,
	"page_count" integer NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transcript_batches_pk" PRIMARY KEY("edition_id","sha256"),
	CONSTRAINT "transcript_batches_section_key" UNIQUE("edition_id","sha256","section_batch_sha256"),
	CONSTRAINT "transcript_batches_sha_check" CHECK ("textbook_private"."transcript_batches"."sha256" ~ '^[0-9a-f]{64}$' and "textbook_private"."transcript_batches"."page_count" > 0)
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."transcript_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "textbook_private"."page_transcripts" ADD CONSTRAINT "page_transcripts_batch_fk" FOREIGN KEY ("edition_id","batch_sha256","section_batch_sha256") REFERENCES "textbook_private"."transcript_batches"("edition_id","sha256","section_batch_sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."page_transcripts" ADD CONSTRAINT "page_transcripts_section_page_fk" FOREIGN KEY ("edition_id","section_batch_sha256","viewer_page") REFERENCES "textbook_private"."section_page_audits"("edition_id","batch_sha256","viewer_page") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."transcript_batches" ADD CONSTRAINT "transcript_batches_sections_fk" FOREIGN KEY ("edition_id","section_batch_sha256") REFERENCES "textbook_private"."section_import_batches"("edition_id","sha256") ON DELETE no action ON UPDATE no action;