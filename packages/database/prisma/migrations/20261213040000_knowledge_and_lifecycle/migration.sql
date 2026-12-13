-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE');

-- CreateEnum
CREATE TYPE "KnowledgeKind" AS ENUM ('POLICY', 'PRODUCT_DOCUMENTATION', 'INCIDENT', 'PRD', 'GENERAL', 'REVIEWED_FEEDBACK');

-- CreateEnum
CREATE TYPE "IndexStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "MaintenanceKind" AS ENUM ('INDEX_KNOWLEDGE', 'SEND_FOLLOW_UP');

-- CreateEnum
CREATE TYPE "MaintenanceStatus" AS ENUM ('QUEUED', 'RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "FollowUpStatus" AS ENUM ('SCHEDULED', 'SENT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FeedbackStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterEnum
ALTER TYPE "WorkStatus" ADD VALUE 'RESOLVED';

-- AlterTable
ALTER TABLE "EngineeringTicket" ADD COLUMN     "blocker" TEXT,
ADD COLUMN     "completionEvidence" TEXT,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "status" "TicketStatus" NOT NULL DEFAULT 'TODO',
ADD COLUMN     "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "WorkRequest" ADD COLUMN     "assigneeId" UUID;

-- CreateTable
CREATE TABLE "KnowledgeDocument" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "key" TEXT NOT NULL,

    CONSTRAINT "KnowledgeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeVersion" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" "KnowledgeKind" NOT NULL,
    "content" TEXT NOT NULL,
    "sourceUrl" TEXT,
    "sourceFeedbackId" UUID,
    "authorId" UUID NOT NULL,
    "status" "IndexStatus" NOT NULL DEFAULT 'PENDING',
    "current" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeChunk" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "offset" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "embeddingModel" TEXT,
    "embedding" vector(1536),

    CONSTRAINT "KnowledgeChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequestSearchEntry" (
    "requestId" UUID NOT NULL,
    "digest" TEXT NOT NULL,
    "embeddingModel" TEXT NOT NULL,
    "embedding" vector(1536) NOT NULL,

    CONSTRAINT "RequestSearchEntry_pkey" PRIMARY KEY ("requestId")
);

-- CreateTable
CREATE TABLE "MaintenanceJob" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "subjectId" UUID NOT NULL,
    "kind" "MaintenanceKind" NOT NULL,
    "status" "MaintenanceStatus" NOT NULL DEFAULT 'QUEUED',
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMPTZ(3),
    "leaseToken" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MaintenanceJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUp" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "recipientId" UUID NOT NULL,
    "actorId" UUID,
    "key" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "dueAt" TIMESTAMPTZ(3) NOT NULL,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'SCHEDULED',

    CONSTRAINT "FollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "recipientId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMPTZ(3),

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RequestFeedback" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "authorId" UUID NOT NULL,
    "resolutionId" UUID,
    "message" TEXT NOT NULL,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewerId" UUID,
    "reviewReason" TEXT,
    "reviewedAt" TIMESTAMPTZ(3),

    CONSTRAINT "RequestFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResolutionRecord" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "digest" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "validatedBy" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedBy" UUID,
    "confirmedAt" TIMESTAMPTZ(3),
    "reason" TEXT,

    CONSTRAINT "ResolutionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeDocument_organisationId_key_key" ON "KnowledgeDocument"("organisationId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeVersion_sourceFeedbackId_key" ON "KnowledgeVersion"("sourceFeedbackId");

-- CreateIndex
CREATE INDEX "KnowledgeVersion_documentId_current_idx" ON "KnowledgeVersion"("documentId", "current");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeVersion_documentId_version_key" ON "KnowledgeVersion"("documentId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeVersion_documentId_digest_key" ON "KnowledgeVersion"("documentId", "digest");

-- CreateIndex
CREATE INDEX "KnowledgeChunk_digest_embeddingModel_idx" ON "KnowledgeChunk"("digest", "embeddingModel");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeChunk_versionId_position_key" ON "KnowledgeChunk"("versionId", "position");

-- CreateIndex
CREATE INDEX "MaintenanceJob_status_availableAt_idx" ON "MaintenanceJob"("status", "availableAt");

-- CreateIndex
CREATE INDEX "MaintenanceJob_status_leaseUntil_idx" ON "MaintenanceJob"("status", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "MaintenanceJob_kind_subjectId_key" ON "MaintenanceJob"("kind", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "FollowUp_requestId_revision_key_key" ON "FollowUp"("requestId", "revision", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_jobId_key" ON "Notification"("jobId");

-- CreateIndex
CREATE INDEX "Notification_organisationId_recipientId_createdAt_idx" ON "Notification"("organisationId", "recipientId", "createdAt");

-- CreateIndex
CREATE INDEX "RequestFeedback_requestId_createdAt_idx" ON "RequestFeedback"("requestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ResolutionRecord_requestId_revision_digest_key" ON "ResolutionRecord"("requestId", "revision", "digest");

-- AddForeignKey
ALTER TABLE "KnowledgeDocument" ADD CONSTRAINT "KnowledgeDocument_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeVersion" ADD CONSTRAINT "KnowledgeVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "KnowledgeDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "KnowledgeVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestSearchEntry" ADD CONSTRAINT "RequestSearchEntry_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceJob" ADD CONSTRAINT "MaintenanceJob_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "MaintenanceJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequestFeedback" ADD CONSTRAINT "RequestFeedback_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResolutionRecord" ADD CONSTRAINT "ResolutionRecord_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
