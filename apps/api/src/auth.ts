import { identitySchema, loginSchema, type Identity } from '@agent/contracts';
import type { Prisma, PrismaClient } from '@agent/database';
import { verifyPassword } from '@agent/database/passwords';
import { Router, type CookieOptions, type Request, type RequestHandler } from 'express';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import type { ApiConfig } from './config.js';
import { sendError } from './http.js';
import { principal, requirePermission } from './rbac.js';

const uuid = z.uuid();
const issuer = 'autonomous-ai-agent';
const audience = 'workspace';
const identityFields = {
  role: true,
  user: { select: { id: true, email: true, name: true } },
  organisation: { select: { id: true, name: true } },
} as const satisfies Prisma.MembershipSelect;

type IdentityRow = Prisma.MembershipGetPayload<{ select: typeof identityFields }>;

function publicIdentity({ user, organisation, role }: IdentityRow): Identity {
  return identitySchema.parse({ ...user, organisation, role });
}

export function createAuth(db: PrismaClient, config: ApiConfig, rateLimitLogin: RequestHandler) {
  const signingKey = new TextEncoder().encode(config.JWT_SECRET);
  const cookieName = config.NODE_ENV === 'production' ? '__Host-agent_session' : 'agent_session';
  const cookieOptions: CookieOptions = {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  };

  async function readSession(req: Request) {
    const token: unknown = req.cookies[cookieName];
    if (typeof token !== 'string' || token.length > 1024) return null;

    try {
      const { payload } = await jwtVerify(token, signingKey, {
        algorithms: ['HS256'],
        issuer,
        audience,
        requiredClaims: ['sub', 'jti', 'iat', 'exp'],
      });
      const sessionId = uuid.safeParse(payload.jti);
      const userId = uuid.safeParse(payload.sub);
      return sessionId.success && userId.success ? { id: sessionId.data, userId: userId.data } : null;
    } catch {
      return null;
    }
  }

  const authenticate: RequestHandler = async (req, res, next) => {
    const claims = await readSession(req);
    if (claims) {
      const session = await db.session.findFirst({
        where: {
          id: claims.id,
          expiresAt: { gt: new Date() },
          membership: { active: true, userId: claims.userId, organisation: { slug: config.ORG_SLUG } },
        },
        select: { membership: { select: identityFields } },
      });
      if (session) res.locals.identity = publicIdentity(session.membership);
    }
    next();
  };

  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.post('/login', rateLimitLogin, async (req, res) => {
    const input = loginSchema.safeParse(req.body);
    if (!input.success) {
      sendError(res, 400, 'INVALID_LOGIN_INPUT', 'Enter a valid email and password.');
      return;
    }

    const membership = await db.membership.findFirst({
      where: {
        active: true,
        organisation: { slug: config.ORG_SLUG },
        user: { email: input.data.email },
      },
      select: { id: true, user: { select: { passwordHash: true } } },
    });

    const passwordMatches = await verifyPassword(input.data.password, membership?.user.passwordHash);
    if (!membership || !passwordMatches) {
      sendError(res, 401, 'INVALID_CREDENTIALS', 'The email or password is incorrect.');
      return;
    }

    const now = Math.floor(Date.now() / 1000);
    const expires = now + config.SESSION_TTL_SECONDS;
    const session = await db.$transaction(async tx => {
      await tx.session.deleteMany({
        where: { membershipId: membership.id, expiresAt: { lte: new Date(now * 1000) } },
      });
      return tx.session.create({
        data: { membershipId: membership.id, expiresAt: new Date(expires * 1000) },
        select: { id: true, membership: { select: { ...identityFields, active: true } } },
      });
    });
    if (!session.membership.active) {
      await db.session.deleteMany({ where: { id: session.id } });
      sendError(res, 401, 'INVALID_CREDENTIALS', 'The email or password is incorrect.');
      return;
    }

    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(session.membership.user.id)
      .setJti(session.id)
      .setIssuedAt(now)
      .setExpirationTime(expires)
      .sign(signingKey);

    res.cookie(cookieName, token, { ...cookieOptions, maxAge: config.SESSION_TTL_SECONDS * 1000 });
    res.json({ data: publicIdentity(session.membership) });
  });

  router.post('/logout', async (req, res) => {
    const claims = await readSession(req);
    if (claims) {
      await db.session.deleteMany({
        where: { id: claims.id, membership: { userId: claims.userId, organisation: { slug: config.ORG_SLUG } } },
      });
    }
    res.clearCookie(cookieName, cookieOptions);
    res.json({ data: null });
  });

  router.get('/me', authenticate, requirePermission('identity:read'), (_req, res) => {
    res.json({ data: principal(res) });
  });

  return { router, authenticate };
}
