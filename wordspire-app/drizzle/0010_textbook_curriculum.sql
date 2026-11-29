CREATE TABLE "textbook_private"."page_sections" (
	"edition_id" uuid NOT NULL,
	"batch_sha256" text NOT NULL,
	"viewer_page" integer NOT NULL,
	"section_key" text NOT NULL,
	CONSTRAINT "page_sections_pk" PRIMARY KEY("edition_id","batch_sha256","viewer_page","section_key")
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."page_sections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."section_import_batches" (
	"edition_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"ocr_batch_sha256" text NOT NULL,
	"format_version" integer NOT NULL,
	"section_count" integer NOT NULL,
	"page_count" integer NOT NULL,
	"link_count" integer NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "section_import_batches_pk" PRIMARY KEY("edition_id","sha256"),
	CONSTRAINT "section_import_batches_sha_check" CHECK ("textbook_private"."section_import_batches"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "section_import_batches_counts_check" CHECK ("textbook_private"."section_import_batches"."format_version" > 0 and "textbook_private"."section_import_batches"."section_count" > 0 and "textbook_private"."section_import_batches"."page_count" > 0 and "textbook_private"."section_import_batches"."link_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."section_import_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."section_page_audits" (
	"edition_id" uuid NOT NULL,
	"batch_sha256" text NOT NULL,
	"viewer_page" integer NOT NULL,
	"printed_page_label" text,
	"status" text NOT NULL,
	"evidence" jsonb NOT NULL,
	CONSTRAINT "section_page_audits_pk" PRIMARY KEY("edition_id","batch_sha256","viewer_page"),
	CONSTRAINT "section_page_audits_status_check" CHECK ("textbook_private"."section_page_audits"."status" in ('confirmed', 'needs_review')),
	CONSTRAINT "section_page_audits_evidence_check" CHECK (case when jsonb_typeof("textbook_private"."section_page_audits"."evidence") = 'array' then jsonb_array_length("textbook_private"."section_page_audits"."evidence") > 0 else false end)
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."section_page_audits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "textbook_private"."sections" (
	"edition_id" uuid NOT NULL,
	"batch_sha256" text NOT NULL,
	"section_key" text NOT NULL,
	"parent_key" text,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	"title" text NOT NULL,
	CONSTRAINT "sections_pk" PRIMARY KEY("edition_id","batch_sha256","section_key"),
	CONSTRAINT "sections_sibling_position_unique" UNIQUE NULLS NOT DISTINCT("edition_id","batch_sha256","parent_key","position"),
	CONSTRAINT "sections_kind_check" CHECK ("textbook_private"."sections"."kind" in ('front_matter', 'unit', 'lesson', 'review', 'appendix', 'back_matter')),
	CONSTRAINT "sections_parent_check" CHECK (("textbook_private"."sections"."parent_key" is null and "textbook_private"."sections"."kind" <> 'lesson') or ("textbook_private"."sections"."parent_key" is not null and "textbook_private"."sections"."parent_key" <> "textbook_private"."sections"."section_key" and "textbook_private"."sections"."kind" in ('lesson', 'review'))),
	CONSTRAINT "sections_values_check" CHECK ("textbook_private"."sections"."position" > 0 and length(btrim("textbook_private"."sections"."title")) > 0)
);
--> statement-breakpoint
ALTER TABLE "textbook_private"."sections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "questions" DROP CONSTRAINT "questions_type_check";--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "activity_answer" jsonb;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "activity" jsonb;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "question_ids" jsonb;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "pass_percent" integer;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "passed" boolean;--> statement-breakpoint
ALTER TABLE "stages" ADD COLUMN "pass_percent" integer;--> statement-breakpoint
ALTER TABLE "stages" ADD COLUMN "question_ids" jsonb;--> statement-breakpoint
ALTER TABLE "stages" ADD COLUMN "review_question_ids" jsonb;--> statement-breakpoint
ALTER TABLE "units" ADD COLUMN "lesson_references" jsonb;--> statement-breakpoint
ALTER TABLE "textbook_private"."page_sections" ADD CONSTRAINT "page_sections_audit_fk" FOREIGN KEY ("edition_id","batch_sha256","viewer_page") REFERENCES "textbook_private"."section_page_audits"("edition_id","batch_sha256","viewer_page") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."page_sections" ADD CONSTRAINT "page_sections_section_fk" FOREIGN KEY ("edition_id","batch_sha256","section_key") REFERENCES "textbook_private"."sections"("edition_id","batch_sha256","section_key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."section_import_batches" ADD CONSTRAINT "section_import_batches_ocr_fk" FOREIGN KEY ("edition_id","ocr_batch_sha256") REFERENCES "textbook_private"."import_batches"("edition_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."section_page_audits" ADD CONSTRAINT "section_page_audits_batch_fk" FOREIGN KEY ("edition_id","batch_sha256") REFERENCES "textbook_private"."section_import_batches"("edition_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."section_page_audits" ADD CONSTRAINT "section_page_audits_page_fk" FOREIGN KEY ("edition_id","viewer_page") REFERENCES "textbook_private"."pages"("edition_id","viewer_page") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."sections" ADD CONSTRAINT "sections_batch_fk" FOREIGN KEY ("edition_id","batch_sha256") REFERENCES "textbook_private"."section_import_batches"("edition_id","sha256") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "textbook_private"."sections" ADD CONSTRAINT "sections_parent_fk" FOREIGN KEY ("edition_id","batch_sha256","parent_key") REFERENCES "textbook_private"."sections"("edition_id","batch_sha256","section_key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "page_sections_section_lookup_idx" ON "textbook_private"."page_sections" USING btree ("edition_id","batch_sha256","section_key","viewer_page");--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_activity_check" CHECK ((
      "questions"."type" in ('listen_dispatch','dialogue_partner','sentence_repair','storybook_clues')
      and ("questions"."activity" #>> '{view,kind}') is not distinct from "questions"."type"
    ) or (
      "questions"."type" not in ('listen_dispatch','dialogue_partner','sentence_repair','storybook_clues')
      and "questions"."activity" is null
    ));--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_type_check" CHECK ("questions"."type" in ('picture_pick','spell','meaning_match','letter_sound','cvc','blend',
      'listen_dispatch','dialogue_partner','sentence_repair','storybook_clues'));--> statement-breakpoint
ALTER TABLE "stages" ADD CONSTRAINT "stages_pass_percent_check" CHECK ("stages"."pass_percent" between 1 and 100);