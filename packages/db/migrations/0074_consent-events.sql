CREATE TABLE "consent_events" (
	"id" text PRIMARY KEY NOT NULL,
	"consent_type" text NOT NULL,
	"action" text NOT NULL,
	"consented_at" timestamp NOT NULL,
	"messenger" text NOT NULL,
	"user_id" text NOT NULL,
	"flow" text,
	"source" text,
	"campaign" text,
	"purpose" text NOT NULL,
	"text_version" text NOT NULL,
	"confirm_action" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"exported_at" timestamp
);
--> statement-breakpoint
CREATE INDEX "consent_events_user_idx" ON "consent_events" USING btree ("messenger","user_id");--> statement-breakpoint
CREATE INDEX "consent_events_export_idx" ON "consent_events" USING btree ("exported_at","created_at");--> statement-breakpoint
CREATE INDEX "consent_events_type_time_idx" ON "consent_events" USING btree ("consent_type","consented_at");