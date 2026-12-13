import type { Identity } from '@agent/contracts';
import type { Prisma } from '@agent/database';
import { hasPermission } from '../rbac.js';

export function ownedOrAssigned(actor: Identity): Prisma.WorkRequestWhereInput {
  return { organisationId: actor.organisation.id, OR: [{ ownerId: actor.id }, { assigneeId: actor.id }] };
}

export function requestVisibility(actor: Identity): Prisma.WorkRequestWhereInput {
  const scope = ownedOrAssigned(actor);
  return hasPermission(actor.role, 'patches:review') ?
    { ...scope, OR: [...(scope.OR ?? []), { patches: { some: {} } }] } : scope;
}

export function productVisibility(actor: Identity): Prisma.ProductDocumentWhereInput {
  return { request: {
    organisationId: actor.organisation.id,
    ...(hasPermission(actor.role, 'product:review') ? {} : {
      OR: [{ ownerId: actor.id }, { assigneeId: actor.id }, { product: { participants: { some: { userId: actor.id } } } }],
    }),
  } };
}
