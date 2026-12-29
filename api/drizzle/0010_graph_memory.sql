CREATE TABLE "memory_entities" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "memory_entities_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"library_id" integer NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memory_facts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "memory_facts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"uid" text NOT NULL,
	"library_id" integer NOT NULL,
	"subject_id" integer NOT NULL,
	"relation" text NOT NULL,
	"object_id" integer NOT NULL,
	"text" text NOT NULL,
	"embedding" vector(768) NOT NULL,
	"turn_id" integer,
	"note_id" integer,
	"valid_at" timestamp with time zone NOT NULL,
	"invalid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_facts_uid_unique" UNIQUE("uid")
);
--> statement-breakpoint
ALTER TABLE "memory_entities" ADD CONSTRAINT "memory_entities_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_subject_id_memory_entities_id_fk" FOREIGN KEY ("subject_id") REFERENCES "public"."memory_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_object_id_memory_entities_id_fk" FOREIGN KEY ("object_id") REFERENCES "public"."memory_entities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_turn_id_chat_turns_id_fk" FOREIGN KEY ("turn_id") REFERENCES "public"."chat_turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_facts" ADD CONSTRAINT "memory_facts_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "memory_entities_library_id_key_index" ON "memory_entities" USING btree ("library_id","key");--> statement-breakpoint
CREATE INDEX "memory_facts_library_id_index" ON "memory_facts" USING btree ("library_id");--> statement-breakpoint
CREATE INDEX "memory_facts_turn_id_index" ON "memory_facts" USING btree ("turn_id");--> statement-breakpoint
CREATE INDEX "memory_facts_note_id_index" ON "memory_facts" USING btree ("note_id");