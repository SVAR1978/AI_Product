import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';

export const requestContext: RequestHandler = (_req, res, next) => {
  const requestId = randomUUID();
  res.locals.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
};

export function sendError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message }, requestId: res.locals.requestId });
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (typeof error === 'object' && error !== null && 'type' in error) {
    if (error.type === 'entity.parse.failed') {
      sendError(res, 400, 'INVALID_JSON', 'Send a valid JSON body.');
      return;
    }
    if (error.type === 'entity.too.large') {
      sendError(res, 413, 'BODY_TOO_LARGE', 'The request body is too large.');
      return;
    }
  }
  console.error(JSON.stringify({
    level: 'error',
    event: 'api.request_failed',
    requestId: res.locals.requestId,
    errorType: error instanceof Error ? error.name : 'UnknownError',
  }));
  sendError(res, 500, 'INTERNAL_ERROR', 'The request could not be completed.');
};
