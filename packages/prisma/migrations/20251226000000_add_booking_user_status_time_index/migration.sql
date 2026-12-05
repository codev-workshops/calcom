-- CreateIndex
-- On large live databases, pre-build this index without blocking writes before deploying:
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "Booking_userId_status_endTime_startTime_idx" ON "Booking"("userId", "status", "endTime", "startTime");
CREATE INDEX IF NOT EXISTS "Booking_userId_status_endTime_startTime_idx" ON "Booking"("userId", "status", "endTime", "startTime");
