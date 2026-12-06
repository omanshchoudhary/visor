-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "dailyEventLimit" INTEGER;

-- CreateTable
CREATE TABLE "OrgDailyUsage" (
    "organizationId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "events" INTEGER NOT NULL,

    CONSTRAINT "OrgDailyUsage_pkey" PRIMARY KEY ("organizationId","day")
);

-- AddForeignKey
ALTER TABLE "OrgDailyUsage" ADD CONSTRAINT "OrgDailyUsage_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
