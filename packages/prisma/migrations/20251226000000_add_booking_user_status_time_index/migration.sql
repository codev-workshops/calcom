-- CreateIndex
CREATE INDEX "Booking_userId_status_endTime_startTime_idx" ON "Booking"("userId", "status", "endTime", "startTime");
