-- CreateTable
CREATE TABLE "RouteHour" (
    "projectId" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "hour" TIMESTAMPTZ(3) NOT NULL,
    "requests" INTEGER NOT NULL,
    "clientErrors" INTEGER NOT NULL,
    "serverErrors" INTEGER NOT NULL,
    "durationSumUs" BIGINT NOT NULL,
    "durationMaxUs" INTEGER NOT NULL,
    "latency" INTEGER[],

    CONSTRAINT "RouteHour_pkey" PRIMARY KEY ("projectId","route","method","hour")
);

-- CreateTable
CREATE TABLE "RouteDay" (
    "projectId" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "day" TIMESTAMPTZ(3) NOT NULL,
    "requests" INTEGER NOT NULL,
    "clientErrors" INTEGER NOT NULL,
    "serverErrors" INTEGER NOT NULL,
    "durationSumUs" BIGINT NOT NULL,
    "durationMaxUs" INTEGER NOT NULL,
    "latency" INTEGER[],

    CONSTRAINT "RouteDay_pkey" PRIMARY KEY ("projectId","route","method","day")
);

-- CreateIndex
CREATE INDEX "RouteHour_projectId_hour_idx" ON "RouteHour"("projectId", "hour");

-- CreateIndex
CREATE INDEX "RouteDay_projectId_day_idx" ON "RouteDay"("projectId", "day");

-- AddForeignKey
ALTER TABLE "RouteHour" ADD CONSTRAINT "RouteHour_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RouteDay" ADD CONSTRAINT "RouteDay_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
