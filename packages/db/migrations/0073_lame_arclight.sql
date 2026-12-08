ALTER TABLE "bot_users" ADD COLUMN "blocked_at" timestamp;--> statement-breakpoint
ALTER TABLE "bot_users" ADD COLUMN "blocked_by_operator_id" text;--> statement-breakpoint
ALTER TABLE "bot_users" ADD COLUMN "blocked_by_operator_name" text;