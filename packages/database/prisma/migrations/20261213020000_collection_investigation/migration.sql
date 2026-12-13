-- CreateEnum
CREATE TYPE "PatchStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'TEST_FAILED', 'VERIFIED', 'CANCELLED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

ALTER TYPE "WorkStatus" ADD VALUE 'AWAITING_PATCH_APPROVAL';
ALTER TYPE "WorkStatus" ADD VALUE 'TESTING';
ALTER TYPE "WorkStatus" ADD VALUE 'AWAITING_REVIEW';

-- DropIndex
DROP INDEX "ClassificationRevision_requestId_createdAt_idx";

-- DropIndex
DROP INDEX "ClassificationRevision_requestId_revision_key";

-- CreateTable
CREATE TABLE "PatchProposal" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "rule" JSONB NOT NULL,
    "observation" JSONB NOT NULL,
    "hypothesis" TEXT NOT NULL,
    "evidenceIds" UUID[],
    "status" "PatchStatus" NOT NULL DEFAULT 'PENDING',
    "decidedBy" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "report" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PatchProposal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PatchProposal_status_createdAt_idx" ON "PatchProposal"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PatchProposal_requestId_ordinal_key" ON "PatchProposal"("requestId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "PatchProposal_requestId_digest_key" ON "PatchProposal"("requestId", "digest");

-- CreateIndex
CREATE INDEX "ClassificationRevision_requestId_revision_createdAt_idx" ON "ClassificationRevision"("requestId", "revision", "createdAt");

-- AddForeignKey
ALTER TABLE "PatchProposal" ADD CONSTRAINT "PatchProposal_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
