CREATE TYPE "public"."agent_avatar" AS ENUM('silver', 'ember', 'violet', 'ice', 'rose');--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "avatar" "agent_avatar" DEFAULT 'silver' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "approval_policy" "approval_policy" DEFAULT 'external_actions' NOT NULL;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "onboarded_at" timestamp;