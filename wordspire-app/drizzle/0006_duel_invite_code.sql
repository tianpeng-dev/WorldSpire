ALTER TABLE "duel_rooms" ADD COLUMN "invite_code" varchar(4);--> statement-breakpoint
CREATE UNIQUE INDEX "duel_rooms_invite_code_unq" ON "duel_rooms" USING btree ("invite_code");--> statement-breakpoint
ALTER TABLE "duel_rooms" ADD CONSTRAINT "duel_rooms_invite_code_check" CHECK ("duel_rooms"."invite_code" ~ '^[0-9]{4}$');