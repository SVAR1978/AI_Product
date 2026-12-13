-- Phase 3 left classified product requests at a durable handoff. Resume only those without a product lineage.
WITH resumed AS (
  INSERT INTO "ProductDocument" ("id", "requestId")
  SELECT gen_random_uuid(), request.id
  FROM "WorkRequest" AS request
  WHERE request.status = 'DRAFTING_PRD'
    AND EXISTS (SELECT 1 FROM "Conversation" AS conversation WHERE conversation."requestId" = request.id)
  ON CONFLICT ("requestId") DO NOTHING
  RETURNING "requestId"
)
INSERT INTO "AgentJob" ("id", "requestId", "conversationId", "revision", "status", "availableAt")
SELECT gen_random_uuid(), request.id, conversation.id, request.revision, 'QUEUED'::"JobStatus", clock_timestamp()
FROM resumed
JOIN "WorkRequest" AS request ON request.id = resumed."requestId"
CROSS JOIN LATERAL (
  SELECT id FROM "Conversation"
  WHERE "requestId" = request.id
  ORDER BY "createdAt" DESC, id DESC
  LIMIT 1
) AS conversation
ON CONFLICT ("requestId", "revision") DO UPDATE
SET status = 'QUEUED', "availableAt" = clock_timestamp(), "leaseUntil" = NULL, "leaseToken" = NULL,
    attempts = 0, "turnSteps" = 0
WHERE "AgentJob".status = 'DONE';
