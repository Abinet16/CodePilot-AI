-- CreateEnum
CREATE TYPE "IssueSyncStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "GithubAccountType" AS ENUM ('USER', 'ORGANIZATION', 'ENTERPRISE');

-- CreateEnum
CREATE TYPE "Theme" AS ENUM ('SYSTEM', 'LIGHT', 'DARK');

-- AlterTable
ALTER TABLE "agent_tasks" ADD COLUMN     "last_event_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "repository_id" UUID;

-- AlterTable
ALTER TABLE "github_installations" ADD COLUMN     "account_type" "GithubAccountType";

-- AlterTable
ALTER TABLE "issues" ADD COLUMN     "github_updated_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "repositories" ADD COLUMN     "issues_sync_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "issues_sync_error" TEXT,
ADD COLUMN     "issues_sync_imported" INTEGER,
ADD COLUMN     "issues_sync_retry_at" TIMESTAMP(3),
ADD COLUMN     "issues_sync_started_at" TIMESTAMP(3),
ADD COLUMN     "issues_sync_status" "IssueSyncStatus",
ADD COLUMN     "issues_synced_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "user_settings" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "theme" "Theme" NOT NULL DEFAULT 'SYSTEM',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_settings_user_id_key" ON "user_settings"("user_id");

-- CreateIndex
CREATE INDEX "agent_tasks_repository_id_created_at_idx" ON "agent_tasks"("repository_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_tasks_repository_id_last_event_at_idx" ON "agent_tasks"("repository_id", "last_event_at");

-- CreateIndex
CREATE INDEX "audit_logs_repository_id_created_at_idx" ON "audit_logs"("repository_id", "created_at");

-- CreateIndex
CREATE INDEX "issues_repository_id_state_updated_at_idx" ON "issues"("repository_id", "state", "updated_at");

-- CreateIndex
CREATE INDEX "pull_requests_created_at_idx" ON "pull_requests"("created_at");

-- CreateIndex
CREATE INDEX "task_events_created_at_idx" ON "task_events"("created_at");

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_repository_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: a task's last activity is its newest event, or its creation.
UPDATE "agent_tasks" t
SET "last_event_at" = GREATEST(t."created_at", COALESCE((SELECT max(e."created_at") FROM "task_events" e WHERE e."task_id" = t."id"), t."created_at"));

-- last_event_at is maintained by the database so every writer (API, worker, webhooks)
-- keeps it right without code: it starts at created_at and follows new task events.
CREATE FUNCTION "agent_tasks_init_last_event_at"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."last_event_at" := NEW."created_at";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "agent_tasks_init_last_event_at"
BEFORE INSERT ON "agent_tasks"
FOR EACH ROW EXECUTE FUNCTION "agent_tasks_init_last_event_at"();

CREATE FUNCTION "task_events_touch_task"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "agent_tasks" SET "last_event_at" = NEW."created_at"
  WHERE "id" = NEW."task_id" AND "last_event_at" < NEW."created_at";
  RETURN NULL;
END;
$$;

CREATE TRIGGER "task_events_touch_task"
AFTER INSERT ON "task_events"
FOR EACH ROW EXECUTE FUNCTION "task_events_touch_task"();

-- Backfill: link existing audit entries to their repository, through the task or the
-- repositoryId the API already recorded in metadata (repository.enabled, checks_updated, ...).
UPDATE "audit_logs" a
SET "repository_id" = t."repository_id"
FROM "agent_tasks" t
WHERE a."task_id" = t."id";

UPDATE "audit_logs" a
SET "repository_id" = r."id"
FROM "repositories" r
WHERE a."repository_id" IS NULL
  AND a."metadata" ? 'repositoryId'
  AND a."metadata"->>'repositoryId' = r."id"::text;
