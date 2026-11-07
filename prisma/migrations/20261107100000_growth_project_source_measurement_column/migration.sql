-- Additive, replay-safe: "GrowthProject"."sourceMeasurementId" (NULL on existing rows).
-- A Page Project created from a store measurement's results stores that measurement's
-- id, so the Results sheet can list "Projects created from these results" (spec 7.3).
-- Its index is built CONCURRENTLY in the next migration.
-- A nullable column without a default only changes the catalog, but needs a brief
-- ACCESS EXCLUSIVE lock. lock_timeout gives up after 5s instead of queueing every
-- Project read and write behind a long query.
-- If it times out, Prisma records this migration as failed (P3018) and every later
-- deploy, including scripts/prisma-migrate-deploy.sh's retries, stops at P3009.
-- Recovery is manual: `prisma migrate resolve --rolled-back <this migration>`, then
-- deploy again when the table is quieter.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "GrowthProject" ADD COLUMN IF NOT EXISTS "sourceMeasurementId" TEXT;
COMMIT;
