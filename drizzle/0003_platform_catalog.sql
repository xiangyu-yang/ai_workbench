CREATE TABLE "skill_installs" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"user_id" text NOT NULL,
	"skill_id" text NOT NULL,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "user_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "connectors" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "experts" ADD COLUMN "source" jsonb;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "preinstalled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "skills" ADD COLUMN "source" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "skill_installs_uq" ON "skill_installs" USING btree ("user_id","skill_id");--> statement-breakpoint
CREATE INDEX "skill_installs_org_idx" ON "skill_installs" USING btree ("org_id");
--> statement-breakpoint
-- 现有已发布技能视为组织预装，保持升级前"全员可用"的行为
UPDATE "skills" SET "preinstalled" = true WHERE "status" = 'published';
