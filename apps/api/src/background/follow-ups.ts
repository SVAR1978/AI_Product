import type { Prisma } from '@agent/database';
import type { WorkStatus } from '@agent/contracts';

type RequestScope = { id: string; revision: number; organisationId: string; ownerId: string };

export async function scheduleFollowUp(tx: Prisma.TransactionClient, request: RequestScope,
  input: { key: string; dueAt: Date; reason: string; actorId?: string }): Promise<{ id: string; status: string }> {
  const existing = await tx.followUp.findUnique({
    where: { requestId_revision_key: { requestId: request.id, revision: request.revision, key: input.key } },
  });
  if (existing) return existing;
  const followUp = await tx.followUp.create({ data: {
    ...input, requestId: request.id, revision: request.revision, recipientId: request.ownerId,
  } });
  await tx.maintenanceJob.create({ data: {
    organisationId: request.organisationId, subjectId: followUp.id, kind: 'SEND_FOLLOW_UP', availableAt: followUp.dueAt,
  } });
  return followUp;
}

const waitingReasons: Partial<Record<WorkStatus, string>> = {
  AWAITING_INFORMATION: 'More information is needed to continue this request.',
  AWAITING_PATCH_APPROVAL: 'The proposed patch is waiting for engineering review.',
  AWAITING_REVIEW: 'A verified sandbox candidate is ready for engineering review.',
  AWAITING_PRD_APPROVAL: 'The PRD is waiting for product approval.',
  CONFLICT_DETECTED: 'The product request has an unresolved stakeholder conflict.',
  TRACKING_DELIVERY: 'Engineering delivery is pending on this request.',
  VALIDATING: 'Review the resolution evidence for this request.',
};

export async function scheduleWaitingFollowUp(tx: Prisma.TransactionClient, request: RequestScope, status: WorkStatus) {
  const reason = waitingReasons[status];
  if (!reason) return;
  const [clock] = await tx.$queryRaw<{ dueAt: Date }[]>`SELECT clock_timestamp() + interval '1 day' AS "dueAt"`;
  await scheduleFollowUp(tx, request, { key: `wait:${status}`, dueAt: clock!.dueAt, reason });
}

export async function deliverFollowUp(tx: Prisma.TransactionClient, job: { id: string; subjectId: string; organisationId: string }) {
  const followUp = await tx.followUp.findFirst({ where: {
    id: job.subjectId, request: { organisationId: job.organisationId },
  }, select: { requestId: true } });
  if (!followUp) return;
  await tx.$queryRaw`SELECT id FROM "WorkRequest" WHERE id = ${followUp.requestId}::uuid FOR UPDATE`;
  const row = await tx.followUp.findUnique({
    where: { id: job.subjectId }, include: { request: { select: { status: true, revision: true, owner: { select: { active: true } } } } },
  });
  if (!row || row.status !== 'SCHEDULED') return;
  if (row.revision !== row.request.revision || row.request.status === 'RESOLVED' || !row.request.owner.active
    || (row.key.startsWith('wait:') && row.key !== `wait:${row.request.status}`)) {
    await tx.followUp.update({ where: { id: row.id }, data: { status: 'CANCELLED' } });
    return;
  }
  await tx.notification.createMany({ data: {
    jobId: job.id, organisationId: job.organisationId, recipientId: row.recipientId, requestId: row.requestId, message: row.reason,
  }, skipDuplicates: true });
  await tx.followUp.update({ where: { id: row.id }, data: { status: 'SENT' } });
}
