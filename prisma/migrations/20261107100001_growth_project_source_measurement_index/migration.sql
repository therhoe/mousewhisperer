-- Lists the Page Projects created from one measurement's results (spec 7.3). Named like
-- Prisma's default for @@index([sourceMeasurementId]).
-- CONCURRENTLY keeps "GrowthProject" readable and writable during the build, and cannot
-- share a batch, so this file holds only this statement.
-- If the build fails, Prisma records this migration as failed (P3018) and every later
-- deploy, including scripts/prisma-migrate-deploy.sh's retries, stops at P3009.
-- Postgres keeps an INVALID index that IF NOT EXISTS would then skip. Recovery is manual:
-- DROP INDEX CONCURRENTLY "GrowthProject_sourceMeasurementId_idx"; then
-- `prisma migrate resolve --rolled-back <this migration>`, and deploy again.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "GrowthProject_sourceMeasurementId_idx" ON "GrowthProject"("sourceMeasurementId");
