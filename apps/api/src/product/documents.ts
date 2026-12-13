import { createHash } from 'node:crypto';
import { validatePrd, type ProductContext } from '@agent/ai';
import { claimView, prdContent, type PrdContent } from '@agent/contracts';
import type { Prisma, PrismaClient } from '@agent/database';
import { knowledgeForRevision } from '../knowledge/store.js';

type QueryClient = PrismaClient | Prisma.TransactionClient;

export async function productState(db: QueryClient, documentId: string) {
  const claims = await db.productClaim.findMany({ where: { documentId }, orderBy: [{ revision: 'asc' }, { id: 'asc' }] });
  const conflicts = await db.productConflict.findMany({ where: { documentId }, include: { resolution: true }, orderBy: { id: 'asc' } });
  // A later authorized decision supersedes the choice for the connected set of claims, while all decisions remain stored.
  const groups = new Map<string, { members: Set<string>; winner: string }>();
  const resolved = conflicts.flatMap(conflict => conflict.resolution ? [{ ...conflict.resolution, leftId: conflict.leftId, rightId: conflict.rightId }] : []);
  for (const decision of resolved.sort((a, b) => a.revision - b.revision)) {
    const members = new Set([decision.leftId, decision.rightId,
      ...(groups.get(decision.leftId)?.members ?? []), ...(groups.get(decision.rightId)?.members ?? [])]);
    const group = { members, winner: decision.chosenClaimId };
    for (const id of members) groups.set(id, group);
  }
  const active = claims.filter(claim => (groups.get(claim.id)?.winner ?? claim.id) === claim.id);
  return { claims, conflicts, active, resolved, blocked: conflicts.some(conflict => !conflict.resolution) };
}

export function claimSnapshots(claims: Awaited<ReturnType<typeof productState>>['active']) {
  return claims.map(({ id, authorName, section, topic, statement, createdAt }) => ({
    id, authorName, section, topic, statement, createdAt: createdAt.toISOString(),
  })).map(item => claimView.parse(item));
}

export async function loadProductContext(db: PrismaClient, documentId: string): Promise<ProductContext> {
  const [state, latest] = await Promise.all([
    productState(db, documentId),
    db.prdVersion.findFirst({
      where: { documentId, decision: { approved: true } }, orderBy: { version: 'desc' },
      select: { version: true, content: true, requirements: true },
    }),
  ]);
  const approved = latest ? {
    version: latest.version, content: prdContent.parse(latest.content),
    requirements: claimSnapshots(state.claims.filter(claim => Array.isArray(latest.requirements)
      && latest.requirements.some(snapshot => snapshot && typeof snapshot === 'object' && 'id' in snapshot && snapshot.id === claim.id))),
  } : null;
  return {
    claims: claimSnapshots(state.active), approved,
    decisions: state.resolved.map(({ chosenClaimId, reason }) => ({ chosenClaimId, reason })),
  };
}

export async function recordConflict(tx: Prisma.TransactionClient, documentId: string,
  leftId: string, rightId: string, section: string, rationale: string) {
  const [left, right] = [leftId, rightId].sort() as [string, string];
  return tx.productConflict.upsert({
    where: { documentId_leftId_rightId: { documentId, leftId: left, rightId: right } },
    create: { documentId, leftId: left, rightId: right, section, rationale },
    update: {},
  });
}

async function checkSources(tx: Prisma.TransactionClient, requestId: string, revision: number, body: PrdContent,
  active: Awaited<ReturnType<typeof productState>>['active']) {
  const messages = await tx.workMessage.findMany({
    where: { requestId, speaker: 'HUMAN' }, select: { id: true, content: true },
  });
  const sources = new Map(messages.map(message => [message.id, message.content]));
  for (const claim of active) sources.set(claim.id, claim.statement);
  const knowledge = await knowledgeForRevision(tx, requestId, revision);
  for (const hit of knowledge.hits) sources.set(hit.chunkId, hit.excerpt);
  return validatePrd(body, active.map(claim => claim.id), sources);
}

export async function storeDraft(tx: Prisma.TransactionClient, request: { id: string; revision: number }, body: PrdContent) {
  const document = await tx.productDocument.findUniqueOrThrow({ where: { requestId: request.id } });
  const state = await productState(tx, document.id);
  if (state.blocked) return { status: 'CONFLICT_DETECTED' } as const;
  const invalid = await checkSources(tx, request.id, request.revision, body, state.active);
  if (invalid) return { status: 'ESCALATED', code: invalid } as const;
  const latest = await tx.prdVersion.findFirst({
    where: { documentId: document.id }, orderBy: { version: 'desc' }, select: { version: true },
  });
  const version = (latest?.version ?? 0) + 1;
  const requirements = claimSnapshots(state.active);
  const digest = createHash('sha256').update(JSON.stringify([request.id, request.revision, version, body, requirements])).digest('hex');
  const draft = await tx.prdVersion.create({ data: {
    documentId: document.id, version, revision: request.revision, digest, content: body, requirements,
  } });
  return { status: 'AWAITING_PRD_APPROVAL', id: draft.id, version, digest } as const;
}

export function ticketRows(content: PrdContent, versionId: string) {
  const criteria = new Map(content.acceptanceCriteria.map(item => [item.key, item.condition]));
  return content.functionalRequirements.map(item => ({
    versionId, requirementKey: item.key, title: item.title, description: item.description, userStory: item.userStory,
    acceptanceCriteria: [...new Set(item.acceptanceCriteriaKeys)].map(key => criteria.get(key)!),
    dependencyKeys: [...new Set(item.dependencyKeys)], priority: item.priority,
  }));
}
