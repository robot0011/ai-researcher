CREATE TABLE "experiments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "experiments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"paper_id" integer NOT NULL,
	"position" integer NOT NULL,
	"page" integer NOT NULL,
	"method" text NOT NULL,
	"dataset" text NOT NULL,
	"baselines" jsonb NOT NULL,
	"metrics" jsonb NOT NULL,
	"quote" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "papers" ADD COLUMN "experiments_status" text DEFAULT 'waiting' NOT NULL;--> statement-breakpoint
ALTER TABLE "papers" ADD COLUMN "experiments_error" text;--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_paper_id_papers_id_fk" FOREIGN KEY ("paper_id") REFERENCES "public"."papers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "experiments_paper_id_index" ON "experiments" USING btree ("paper_id");