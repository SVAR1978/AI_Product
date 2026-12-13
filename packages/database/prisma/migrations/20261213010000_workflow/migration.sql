-- CreateEnum
CREATE TYPE "WorkStatus" AS ENUM ('GATHERING_CONTEXT', 'CLASSIFYING', 'AWAITING_INFORMATION', 'INVESTIGATING', 'DRAFTING_PRD', 'VALIDATING', 'ESCALATED');

-- CreateEnum
CREATE TYPE "WorkCategory" AS ENUM ('BUG', 'NEW_FEATURE', 'ENHANCEMENT', 'CONFIGURATION_OR_OPERATIONAL_ISSUE', 'DUPLICATE', 'PENDING_INVESTIGATION');

-- CreateEnum
CREATE TYPE "Speaker" AS ENUM ('HUMAN', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "NoteKind" AS ENUM ('FACT', 'ASSUMPTION');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('QUEUED', 'RUNNING', 'DONE');

-- CreateTable
CREATE TABLE "WorkRequest" (
    "id" UUID NOT NULL,
    "organisationId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "intakeKey" UUID NOT NULL,
    "intakeHash" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "WorkStatus" NOT NULL DEFAULT 'GATHERING_CONTEXT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "steps" INTEGER NOT NULL DEFAULT 0,
    "modelCalls" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "WorkRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Conversation" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkMessage" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "speaker" "Speaker" NOT NULL,
    "content" TEXT NOT NULL,
    "clientKey" UUID,
    "questionSlot" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntakeNote" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "kind" "NoteKind" NOT NULL,
    "slot" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntakeNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClassificationRevision" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "category" "WorkCategory" NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "rationale" TEXT NOT NULL,
    "evidenceIds" UUID[],
    "unresolvedSlots" TEXT[],
    "nextAction" TEXT NOT NULL,
    "canonicalRequestId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClassificationRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkEvent" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "step" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentJob" (
    "id" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "conversationId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'QUEUED',
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMPTZ(3),
    "leaseToken" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "turnSteps" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AgentJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkRequest_organisationId_ownerId_updatedAt_idx" ON "WorkRequest"("organisationId", "ownerId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkRequest_organisationId_ownerId_intakeKey_key" ON "WorkRequest"("organisationId", "ownerId", "intakeKey");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_requestId_id_key" ON "Conversation"("requestId", "id");

-- CreateIndex
CREATE INDEX "WorkMessage_requestId_revision_createdAt_idx" ON "WorkMessage"("requestId", "revision", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkMessage_requestId_id_key" ON "WorkMessage"("requestId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WorkMessage_requestId_clientKey_key" ON "WorkMessage"("requestId", "clientKey");

-- CreateIndex
CREATE INDEX "IntakeNote_requestId_createdAt_idx" ON "IntakeNote"("requestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IntakeNote_requestId_sourceId_kind_slot_value_key" ON "IntakeNote"("requestId", "sourceId", "kind", "slot", "value");

-- CreateIndex
CREATE INDEX "ClassificationRevision_requestId_createdAt_idx" ON "ClassificationRevision"("requestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClassificationRevision_requestId_revision_key" ON "ClassificationRevision"("requestId", "revision");

-- CreateIndex
CREATE INDEX "WorkEvent_requestId_revision_step_kind_idx" ON "WorkEvent"("requestId", "revision", "step", "kind");

-- CreateIndex
CREATE INDEX "AgentJob_status_availableAt_idx" ON "AgentJob"("status", "availableAt");

-- CreateIndex
CREATE INDEX "AgentJob_status_leaseUntil_idx" ON "AgentJob"("status", "leaseUntil");

-- CreateIndex
CREATE UNIQUE INDEX "AgentJob_requestId_revision_key" ON "AgentJob"("requestId", "revision");

-- AddForeignKey
ALTER TABLE "WorkRequest" ADD CONSTRAINT "WorkRequest_organisationId_ownerId_fkey" FOREIGN KEY ("organisationId", "ownerId") REFERENCES "Membership"("organisationId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkMessage" ADD CONSTRAINT "WorkMessage_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkMessage" ADD CONSTRAINT "WorkMessage_requestId_conversationId_fkey" FOREIGN KEY ("requestId", "conversationId") REFERENCES "Conversation"("requestId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntakeNote" ADD CONSTRAINT "IntakeNote_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntakeNote" ADD CONSTRAINT "IntakeNote_requestId_sourceId_fkey" FOREIGN KEY ("requestId", "sourceId") REFERENCES "WorkMessage"("requestId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClassificationRevision" ADD CONSTRAINT "ClassificationRevision_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkEvent" ADD CONSTRAINT "WorkEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentJob" ADD CONSTRAINT "AgentJob_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "WorkRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
