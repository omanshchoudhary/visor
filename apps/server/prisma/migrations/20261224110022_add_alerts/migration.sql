-- CreateEnum
CREATE TYPE "AlertKind" AS ENUM ('ERROR_RATE', 'SLOW', 'NEW_ISSUE', 'REGRESSION');

-- CreateEnum
CREATE TYPE "AlertPhase" AS ENUM ('START', 'END');

-- CreateEnum
CREATE TYPE "AlertChannel" AS ENUM ('SLACK', 'EMAIL');

-- CreateEnum
CREATE TYPE "AlertMessageStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "alertDue" "AlertKind";

-- CreateTable
CREATE TABLE "AlertRule" (
    "projectId" TEXT NOT NULL,
    "kind" "AlertKind" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "threshold" DOUBLE PRECISION,
    "windowMinutes" INTEGER,
    "firingAlertId" TEXT,
    "quietUntil" TIMESTAMPTZ(3),

    CONSTRAINT "AlertRule_pkey" PRIMARY KEY ("projectId","kind")
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "kind" "AlertKind" NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "endedAt" TIMESTAMPTZ(3),
    "value" DOUBLE PRECISION,
    "threshold" DOUBLE PRECISION,
    "windowMinutes" INTEGER,
    "issueCount" INTEGER,
    "issues" JSONB,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertMessage" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "phase" "AlertPhase" NOT NULL,
    "channel" "AlertChannel" NOT NULL,
    "userId" TEXT,
    "status" "AlertMessageStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AlertMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AlertEmail" (
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "AlertEmail_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateTable
CREATE TABLE "SlackConnection" (
    "projectId" TEXT NOT NULL,
    "encryptedUrl" TEXT NOT NULL,
    "ending" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SlackConnection_pkey" PRIMARY KEY ("projectId")
);

-- CreateIndex
CREATE INDEX "Alert_projectId_startedAt_idx" ON "Alert"("projectId", "startedAt");

-- CreateIndex
CREATE INDEX "Alert_startedAt_idx" ON "Alert"("startedAt");

-- CreateIndex
CREATE INDEX "AlertMessage_alertId_idx" ON "AlertMessage"("alertId");

-- CreateIndex
CREATE INDEX "AlertMessage_userId_idx" ON "AlertMessage"("userId");

-- CreateIndex
CREATE INDEX "AlertMessage_status_nextAttemptAt_idx" ON "AlertMessage"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "AlertEmail_userId_idx" ON "AlertEmail"("userId");

-- CreateIndex
CREATE INDEX "Issue_alertDue_idx" ON "Issue"("alertDue");

-- AddForeignKey
ALTER TABLE "AlertRule" ADD CONSTRAINT "AlertRule_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertMessage" ADD CONSTRAINT "AlertMessage_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "Alert"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertMessage" ADD CONSTRAINT "AlertMessage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertEmail" ADD CONSTRAINT "AlertEmail_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AlertEmail" ADD CONSTRAINT "AlertEmail_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SlackConnection" ADD CONSTRAINT "SlackConnection_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- existing projects get the same rules a new one starts with
INSERT INTO "AlertRule" ("projectId", "kind", "threshold", "windowMinutes")
SELECT "Project"."id", "rule"."kind"::"AlertKind", "rule"."threshold", "rule"."windowMinutes"
FROM "Project"
CROSS JOIN (
    VALUES
        ('ERROR_RATE', 0.05::double precision, 5),
        ('SLOW', 1000::double precision, 5),
        ('NEW_ISSUE', NULL, NULL),
        ('REGRESSION', NULL, NULL)
) AS "rule"("kind", "threshold", "windowMinutes");
