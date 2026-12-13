-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.

ALTER TYPE "WorkStatus" ADD VALUE 'AWAITING_PRD_APPROVAL';
ALTER TYPE "WorkStatus" ADD VALUE 'CONFLICT_DETECTED';
ALTER TYPE "WorkStatus" ADD VALUE 'PRODUCT_CHANGES_REQUESTED';
ALTER TYPE "WorkStatus" ADD VALUE 'TRACKING_DELIVERY';

-- CreateTable
CREATE TABLE "ProductDocument" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,

    CONSTRAINT "ProductDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductParticipant" (
    "documentId" UUID NOT NULL,
    "userId" UUID NOT NULL,

    CONSTRAINT "ProductParticipant_pkey" PRIMARY KEY ("documentId","userId")
);

-- CreateTable
CREATE TABLE "ProductClaim" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "authorName" TEXT NOT NULL,
    "clientKey" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "topic" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductConflict" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "leftId" UUID NOT NULL,
    "rightId" UUID NOT NULL,
    "section" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductConflict_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConflictResolution" (
    "id" UUID NOT NULL,
    "conflictId" UUID NOT NULL,
    "chosenClaimId" UUID NOT NULL,
    "decidedBy" UUID NOT NULL,
    "reviewerName" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConflictResolution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrdVersion" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "requirements" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrdVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrdDecision" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "approved" BOOLEAN NOT NULL,
    "decidedBy" UUID NOT NULL,
    "reviewerName" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrdDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EngineeringTicket" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "requirementKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "userStory" TEXT NOT NULL,
    "acceptanceCriteria" TEXT[],
    "dependencyKeys" TEXT[],
    "priority" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EngineeringTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductDocument_requestId_key" ON "ProductDocument"("requestId");

-- CreateIndex
CREATE INDEX "ProductParticipant_userId_idx" ON "ProductParticipant"("userId");

-- CreateIndex
CREATE INDEX "ProductClaim_documentId_topic_idx" ON "ProductClaim"("documentId", "topic");

-- CreateIndex
CREATE UNIQUE INDEX "ProductClaim_documentId_id_key" ON "ProductClaim"("documentId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProductClaim_documentId_authorId_clientKey_key" ON "ProductClaim"("documentId", "authorId", "clientKey");

-- CreateIndex
CREATE UNIQUE INDEX "ProductConflict_documentId_leftId_rightId_key" ON "ProductConflict"("documentId", "leftId", "rightId");

-- CreateIndex
CREATE UNIQUE INDEX "ConflictResolution_conflictId_key" ON "ConflictResolution"("conflictId");

-- CreateIndex
CREATE UNIQUE INDEX "PrdVersion_documentId_version_key" ON "PrdVersion"("documentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "PrdVersion_documentId_revision_key" ON "PrdVersion"("documentId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "PrdDecision_versionId_key" ON "PrdDecision"("versionId");

-- CreateIndex
CREATE UNIQUE INDEX "EngineeringTicket_versionId_requirementKey_key" ON "EngineeringTicket"("versionId", "requirementKey");

-- AddForeignKey
ALTER TABLE "ProductDocument" ADD CONSTRAINT "ProductDocument_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductParticipant" ADD CONSTRAINT "ProductParticipant_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ProductDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductClaim" ADD CONSTRAINT "ProductClaim_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ProductDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductConflict" ADD CONSTRAINT "ProductConflict_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ProductDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductConflict" ADD CONSTRAINT "ProductConflict_documentId_leftId_fkey" FOREIGN KEY ("documentId", "leftId") REFERENCES "ProductClaim"("documentId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductConflict" ADD CONSTRAINT "ProductConflict_documentId_rightId_fkey" FOREIGN KEY ("documentId", "rightId") REFERENCES "ProductClaim"("documentId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConflictResolution" ADD CONSTRAINT "ConflictResolution_conflictId_fkey" FOREIGN KEY ("conflictId") REFERENCES "ProductConflict"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrdVersion" ADD CONSTRAINT "PrdVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ProductDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrdDecision" ADD CONSTRAINT "PrdDecision_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "PrdVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EngineeringTicket" ADD CONSTRAINT "EngineeringTicket_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "PrdVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
