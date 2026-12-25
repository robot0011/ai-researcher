CREATE TABLE "note_papers" (
	"note_id" integer NOT NULL,
	"paper_id" integer NOT NULL,
	CONSTRAINT "note_papers_note_id_paper_id_pk" PRIMARY KEY("note_id","paper_id")
);
--> statement-breakpoint
CREATE TABLE "notes" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"uid" text NOT NULL,
	"library_id" integer NOT NULL,
	"text" text NOT NULL,
	"question" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notes_uid_unique" UNIQUE("uid")
);
--> statement-breakpoint
ALTER TABLE "papers" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "note_papers" ADD CONSTRAINT "note_papers_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_papers" ADD CONSTRAINT "note_papers_paper_id_papers_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_papers_paper_id_index" ON "note_papers" USING btree ("paper_id");--> statement-breakpoint
CREATE INDEX "notes_library_id_index" ON "notes" USING btree ("library_id");