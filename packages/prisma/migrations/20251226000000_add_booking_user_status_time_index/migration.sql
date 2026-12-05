-- CreateIndex
-- On large live databases, pre-build this index without blocking writes before deploying:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "Booking_userId_status_endTime_startTime_idx" ON "Booking"("userId", "status", "endTime", "startTime");
-- An interrupted concurrent build leaves an invalid index. Fail instead of skipping it, so it can be rebuilt concurrently.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = to_regclass('"Booking_userId_status_endTime_startTime_idx"') AND NOT indisvalid
  ) THEN
    RAISE EXCEPTION 'Index "Booking_userId_status_endTime_startTime_idx" is invalid. Drop it and rebuild it with CREATE INDEX CONCURRENTLY before rerunning this migration.';
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "Booking_userId_status_endTime_startTime_idx" ON "Booking"("userId", "status", "endTime", "startTime");
