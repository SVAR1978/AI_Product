import type { Identity, Role } from '@agent/contracts';
import type { RequestHandler, Response } from 'express';
import { sendError } from './http.js';

const permissions = {
  REQUESTER: ['identity:read', 'requests:read', 'requests:write'],
  PRODUCT_MANAGER: ['identity:read', 'requests:read', 'requests:write', 'product:review'],
  ENGINEER: ['identity:read', 'requests:read', 'requests:write', 'patches:review'],
  ADMIN: ['identity:read', 'requests:read', 'requests:write', 'users:read', 'patches:review', 'product:review'],
} as const satisfies Record<Role, readonly string[]>;

type Permission = (typeof permissions)[Role][number];

export function hasPermission(role: Role, permission: Permission): boolean {
  const grants: readonly Permission[] = permissions[role];
  return grants.includes(permission);
}

export function principal(res: Response): Identity | undefined {
  return res.locals.identity as Identity | undefined;
}

export function requirePermission(permission: Permission): RequestHandler {
  return (_req, res, next) => {
    const identity = principal(res);
    if (!identity) {
      sendError(res, 401, 'UNAUTHENTICATED', 'Sign in to continue.');
      return;
    }
    if (!hasPermission(identity.role, permission)) {
      sendError(res, 403, 'FORBIDDEN', 'You do not have access to this resource.');
      return;
    }
    next();
  };
}
