# Autonomous AI Product & Engineering Agent

This recruitment project is planned as an internal request workspace for business, product and engineering teams. A requester describes a problem in natural language. The agent gathers context, retrieves evidence and advances a persistent workflow. People approve versioned decisions and review verified sandbox changes.

Phase 1 delivers the workspace foundation. The React web app supports sign-in, sign-out, a profile view, and an administrator directory. The Express API uses PostgreSQL for identity and revocable sessions and Redis for sign-in rate limiting. The separate Collection Management System service has its own database credentials and health endpoints.

The Phase 2 design uses one central LangGraph.js orchestrator, six functional modules, and a shared tool gateway. See the roadmap for the implementation sequence.

## Run Phase 1

Prerequisites are Node.js 22.12 or later, npm, and a running Docker engine with Compose v2. Use a recent Node 22 or 24 LTS release for local development.

```sh
npm ci
node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
const env = readFileSync(".env.example", "utf8")
  .replace(/^JWT_SECRET=$/m, "JWT_SECRET=" + randomBytes(32).toString("hex"))
  .replace(/^DEMO_PASSWORD=$/m, "DEMO_PASSWORD=" + randomBytes(24).toString("base64url"));
writeFileSync(".env", env, { flag: "wx", mode: 0o600 });
'
docker compose up -d --build --wait postgres redis
npm run db:migrate
npm run db:seed
npm run dev
```

The environment command creates `.env` once. Use your existing configuration on subsequent runs. The sample PostgreSQL and Redis port bindings and credentials are for local development. Changing a database password in `.env` after first initialization requires changing the corresponding role password in PostgreSQL too.

Open [the workspace](http://localhost:5173). The API listens on port `4100` and the sandbox on `4101`. Use the `DEMO_PASSWORD` in your local `.env` with any of these synthetic accounts.

| Account | Role |
| --- | --- |
| `requester@example.test` | Requester |
| `product@example.test` | Product manager |
| `engineer@example.test` | Engineer |
| `admin@example.test` | Admin |

The seed runs in development and is safe to repeat. It preserves existing passwords, roles and membership status. The web app uses the Vite proxy for `/api`. Keep `WEB_ORIGIN` equal to the exact browser origin. Browser login and logout rely on that origin check. Production cookie configuration requires an HTTPS origin.

## Verify the foundation

```sh
npm run typecheck
npm run build
npm test
npm run test:integration
curl -fsS http://127.0.0.1:4100/api/v1/health/ready
curl -fsS http://127.0.0.1:4101/api/v1/health/ready
```

The integration suite uses the Compose Redis service and applies its own migrations to `agent_test`. Its fixtures are scoped to the test run. Stop the app processes with Ctrl-C and the data services with `docker compose stop`. See the [verification report](docs/evaluations/EVALUATION_REPORT.md) and [current limitations](docs/LIMITATIONS.md).

| Planning artifact | Contents |
| --- | --- |
| [Requirements and traceability](docs/REQUIREMENTS.md) | Assignment coverage, MVP scope and acceptance checks |
| [System architecture](docs/architecture/ARCHITECTURE.md) | Components, data flow, tool boundaries and recovery |
| [Agent workflow](docs/architecture/WORKFLOW.md) | State, actions, transitions and completion rules |
| [Database design](docs/architecture/DATABASE.md) | Entities, constraints, transactions and data retention |
| [API design](docs/api/API_DESIGN.md) | Routes, permissions and response contracts |
| [Implementation roadmap](docs/ROADMAP.md) | Seven calendar days, evaluation plan, risks and repository layout |
| [Decision log](docs/decisions/DECISION_LOG.md) | Alternatives, proposed choices and trade-offs |
