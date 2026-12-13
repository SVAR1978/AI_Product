import { reproduction, testReport } from '@agent/contracts';
import type { Prisma } from '@agent/database';
import { hash } from '../knowledge/store.js';

type Request = { id: string; revision: number; status: string; organisationId: string; ownerId: string };

export async function resolutionEvidence(tx: Prisma.TransactionClient, request: Request) {
  const { id, revision } = request;
  if (!['AWAITING_REVIEW', 'VALIDATING'].includes(request.status)) return null;
  const draft = await tx.prdVersion.findFirst({
    where: { revision, document: { requestId: id }, decision: { approved: true } },
    include: { tickets: { orderBy: { requirementKey: 'asc' } } },
  });
  if (draft) {
    if (!draft.tickets.length || draft.tickets.some(ticket => ticket.status !== 'DONE' || !ticket.completionEvidence)) return null;
    return {
      kind: 'PRODUCT_DELIVERY', versionId: draft.id, approvalDigest: draft.digest,
      tickets: draft.tickets.map(ticket => ({ id: ticket.id, revision: ticket.revision, requirementKey: ticket.requirementKey,
        acceptanceCriteria: ticket.acceptanceCriteria, evidence: ticket.completionEvidence! })),
    };
  }
  const patch = await tx.patchProposal.findFirst({ where: { requestId: id, revision, status: 'VERIFIED' }, orderBy: { ordinal: 'desc' } });
  if (patch) {
    const observed = reproduction.safeParse(patch.observation);
    const report = testReport.safeParse(patch.report);
    const review = await tx.workEvent.findFirst({ where: { requestId: id, revision, kind: 'REVIEW', payload: { path: ['patchId'], equals: patch.id } } });
    if (!review || !observed.success || !report.success || report.data.exitCode !== 0 || !report.data.tests.every(test => test.passed)) return null;
    return { kind: 'SANDBOX_FIX', patchId: patch.id, candidateDigest: report.data.candidateDigest, reviewId: review.id,
      sandboxOnly: true, comparison: report.data.tests[0], date: observed.data.date };
  }
  const classification = await tx.classificationRevision.findFirst({
    where: { requestId: id, revision }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  if (!classification) return null;
  const tools = await tx.workEvent.findMany({ where: { requestId: id, revision, kind: 'TOOL', id: { in: classification.evidenceIds } } });
  for (const tool of tools) {
    const payload = tool.payload as Prisma.JsonObject;
    if (payload.status !== 'ok' || !payload.output || typeof payload.output !== 'object' || Array.isArray(payload.output)) continue;
    const output = payload.output as Prisma.JsonObject;
    if (classification.category === 'CONFIGURATION_OR_OPERATIONAL_ISSUE'
      && payload.name === 'inspect_calling_policy' && output.allowed === false) {
      return { kind: 'POLICY', classificationId: classification.id, toolId: tool.id, observation: output };
    }
    if (classification.category === 'DUPLICATE' && classification.canonicalRequestId && payload.name === 'list_related_requests') {
      const target = await tx.workRequest.findFirst({
        where: { id: classification.canonicalRequestId, ownerId: request.ownerId, organisationId: request.organisationId },
        select: { id: true, title: true },
      });
      if (target && Array.isArray(output.candidates) && output.candidates.some(candidate =>
        candidate && typeof candidate === 'object' && !Array.isArray(candidate) && candidate.id === target.id)) {
        return { kind: 'DUPLICATE', classificationId: classification.id, toolId: tool.id, canonicalRequest: target };
      }
    }
  }
  return null;
}

export const resolutionDigest = (request: Request, evidence: Prisma.InputJsonObject) =>
  hash(JSON.stringify([request.id, request.revision, evidence]));
