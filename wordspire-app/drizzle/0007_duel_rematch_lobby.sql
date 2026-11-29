DROP INDEX "duel_answers_player_round_unq";--> statement-breakpoint
ALTER TABLE "duel_answers" ADD COLUMN "match_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "duel_rooms" ADD COLUMN "is_public" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "duel_rooms" ADD COLUMN "match_number" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "duel_rooms_public_host_seen_idx" ON "duel_rooms" USING btree ("host_seen_at") WHERE "duel_rooms"."is_public";--> statement-breakpoint
CREATE UNIQUE INDEX "duel_answers_player_round_unq" ON "duel_answers" USING btree ("room_id","match_number","round_index","player_id");