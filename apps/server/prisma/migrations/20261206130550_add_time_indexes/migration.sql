-- CreateIndex
CREATE INDEX "Event_startedAt_idx" ON "Event"("startedAt");

-- CreateIndex
CREATE INDEX "RouteDay_day_idx" ON "RouteDay"("day");

-- CreateIndex
CREATE INDEX "RouteHour_hour_idx" ON "RouteHour"("hour");

-- CreateIndex
CREATE INDEX "RouteMinute_minute_idx" ON "RouteMinute"("minute");
