ALTER TABLE "chat_turns" ADD COLUMN "memory_key" text;--> statement-breakpoint
CREATE INDEX "chat_turns_memory_key_index" ON "chat_turns" USING btree ("memory_key");