-- CreateIndex
-- On large live databases, pre-build this index without blocking writes before deploying:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "Booking_userId_status_endTime_startTime_idx" ON "Booking"("userId", "status", "endTime", "startTime");
-- An interrupted concurrent build leaves an invalid index, which is dropped here so it gets rebuilt.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = to_regclass('"Booking_userId_status_endTime_startTime_idx"') AND NOT indisvalid
  ) THEN
    DROP INDEX "Booking_userId_status_endTime_startTime_idx";
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "Booking_userId_status_endTime_startTime_idx" ON "Booking"("userId", "status", "endTime", "startTime");
