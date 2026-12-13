# Phase 1 verification

Verified on 13 December 2026 in the local workspace using Node.js 25.9.0, npm 11.12.1, Docker Compose 5.7.0, PostgreSQL 17, Redis 8 and Chrome.

| Check | Actual result |
| --- | --- |
| `docker compose up -d --build --wait postgres redis` | Both services healthy. PostgreSQL reported the `vector` extension and Redis returned `PONG`. |
| `npm run db:migrate` and `npm run db:seed` | Applied the identity migration and provisioned four demo accounts. Prisma reported no difference between the platform database and the checked-in schema. |
| `npm run typecheck` and `npm run build` | Passed across the workspaces. An isolated copy with `npm ci` built without a local `.env`. Its Vite bundle was 386 kB minified (119 kB gzip), with upstream Zod annotation warnings. |
| `npm test` | Seven tests passed across three files, covering configuration, salted password hashing and sandbox health semantics. |
| `npm run test:integration` | Twelve tests passed against real PostgreSQL and Redis. The suite checked role access for all four roles, cross-organisation isolation, live membership changes, origin checks, invalid login inputs, cookie revocation, rate limiting and failure when Redis is unavailable. |
| Live service smoke checks | Express and the sandbox returned HTTP 200 on liveness and readiness. The Vite web app returned the workspace page. |
| Local Chrome smoke check | Passed at 390 px width. Verified sign-in as admin and requester, all four demo directory rows, the requester route guard, sign-out and mobile page width. This was a one-off local browser run. |
| `npm audit` | Zero advisories in the final locked npm dependency tree at verification time. |

An initial PostgreSQL launch failed before the schema was created because the Docker entrypoint could not execute the mounted bootstrap script. The project now copies the init script into the PostgreSQL image. A fresh volume initialized successfully using that image.

The five assignment scenarios have no evaluation results yet. This report covers the Phase 1 delivery only.
