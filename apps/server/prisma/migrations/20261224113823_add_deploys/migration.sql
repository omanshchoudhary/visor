-- CreateTable
CREATE TABLE "Deploy" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "url" TEXT,
    "deployedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Deploy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Deploy_projectId_deployedAt_idx" ON "Deploy"("projectId", "deployedAt");

-- CreateIndex
CREATE INDEX "Deploy_deployedAt_idx" ON "Deploy"("deployedAt");

-- AddForeignKey
ALTER TABLE "Deploy" ADD CONSTRAINT "Deploy_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
