import type { Identity, Role } from '@agent/contracts';
import type { RequestHandler, Response } from 'express';
import { sendError } from './http.js';

const permissions = {
  REQUESTER: ['identity:read'],
  PRODUCT_MANAGER: ['identity:read'],
  ENGINEER: ['identity:read'],
  ADMIN: ['identity:read', 'users:read'],
} as const satisfies Record<Role, readonly string[]>;

type Permission = (typeof permissions)[Role][number];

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
    const grants: readonly Permission[] = permissions[identity.role];
    if (!grants.includes(permission)) {
      sendError(res, 403, 'FORBIDDEN', 'You do not have access to this resource.');
      return;
    }
    next();
  };
}
