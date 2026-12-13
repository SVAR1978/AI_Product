# Autonomous AI Product & Engineering Agent

This recruitment project is planned as an internal request workspace for business, product and engineering teams. A requester describes a problem in natural language. The agent gathers context, retrieves evidence and advances a persistent workflow. People approve versioned decisions and review verified sandbox changes.

The React web app supports sign-in, a scoped administrator directory and a request workspace. The Express API uses PostgreSQL for identity, revocable sessions, conversation history and workflow jobs. Redis rate-limits sign-in and intake. The separate Collection Management System service has its own database credentials and health endpoints.

Phase 2 adds a central LangGraph.js orchestrator with requirement-gathering and classification modules. It asks context-specific questions, routes requests, records new classification revisions and can look up related requests through the shared tool gateway.

Phase 3 adds a synthetic Collection Management System and an engineering investigation workflow. The worker can gather evidence, propose a typed collection correction and submit an independently approved candidate to an isolated Docker test runner.

Phase 4 adds product intake, versioned PRDs, stakeholder claims and conflict decisions. An authorized approval creates local engineering tickets for the exact reviewed PRD version.

Phase 5 adds document ingestion, attributed search, reviewed feedback, duplicate candidates, ticket tracking and resolution confirmation. A separate PostgreSQL-backed maintenance queue indexes documents and delivers requester reminders.

## Run locally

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
npm run sandbox:runner:build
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

### Try the request workspace

Set `OPENAI_API_KEY` in your local `.env` before starting the worker for live decisions. `OPENAI_MODEL` defaults to `gpt-4o-mini`. `npm run dev` starts the API, worker, sandbox and web app. Existing installations should run `npm run db:migrate` before starting the services.

Sign in and choose **New request** from the overview or Requests. Submit a brief problem statement. If the worker asks a question, send a reply or select **Start a new conversation** to add information across sessions. **Classification history** shows each revision and its evidence. With no key configured, the worker records `MODEL_NOT_CONFIGURED`, and the request history remains available. [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

### Investigate the collection sandbox

Open [Collection Management System](http://127.0.0.1:4101) for daily and overall totals, payment records, agent productivity, policy and calculation logs. Seed data is installed automatically in the sandbox database. Run `npm run sandbox:reset` to reset local synthetic payments and logs.

As the requester, report that the dashboard for **2026-03-31** shows four transactions and 3,800 minor units when you expect two and 2,200. Open **Approvals** with the engineer account to review the evidence and approve a candidate for isolated testing. The request’s **Investigation** tab shows the evidence, highlighted diff, assertion results, and local review artifact. **Tool history** shows the recorded requests and tool results. [Phase 3 demo](docs/demo/PHASE_3.md)

### Review a product request

Submit a feature or enhancement through **Requests**. Use the conversation to answer product questions. Open **Product requirements** to see the generated PRD, grant access to another organisation member, or submit an attributed requirement. Use a shared topic such as `report_access` for related statements.

The product-manager account can resolve conflicts and approve or reject the current version. A later statement makes any earlier draft ineligible for approval, and unresolved conflicts block new tickets. Approved versions and their tickets remain visible in history. [Phase 4 demo](docs/demo/PHASE_4.md)

### Search knowledge and manage delivery

Use **Knowledge base** to search indexed text and Markdown and inspect the exact cited version. Administrators can ingest documents and reindex existing versions. Product managers and administrators can review stakeholder feedback for publication to the organisation’s knowledge base. **Inbox** shows due follow-ups.

Use the **Workflow** tab of a request to assign an owner, schedule a reminder, validate the current evidence, confirm a resolution, or reopen the request. Approved product versions expose ticket status, blockers, dependencies and completion evidence. A reopened request preserves earlier decisions and confirmations. [Phase 5 demo](docs/demo/PHASE_5.md)

`KNOWLEDGE_EMBEDDINGS=disabled` uses PostgreSQL lexical search. To enable semantic search, set `KNOWLEDGE_EMBEDDINGS=openai` with a valid `OPENAI_API_KEY`, restart the API and worker, and reindex existing documents. Indexing and search send relevant text to the configured embedding provider. The default model uses 1,536 dimensions and the database ranks vectors by cosine distance. [OpenAI embedding configuration](https://developers.openai.com/api/docs/guides/embeddings)

Use **Engineering tickets** to filter delivery status and open the approved PRD version that generated each ticket. Administrators can filter the **Audit log** by workflow, tools, product, failures, or model calls.

## Verify the workspace

```sh
npm run typecheck
npm run build
npm test
npm run test:integration
curl -fsS http://127.0.0.1:4100/api/v1/health/ready
curl -fsS http://127.0.0.1:4101/api/v1/health/ready
```

The integration suite uses Compose Redis, applies migrations to `agent_test`, and starts a loopback sandbox with real PostgreSQL fixtures. Build the local validation image before running it. Tests inject scripted model decisions and exercise real tools and the Docker runner. Stop the app processes with Ctrl-C and the data services with `docker compose stop`. See the [verification report](docs/evaluations/EVALUATION_REPORT.md) and [current limitations](docs/LIMITATIONS.md).

| Planning artifact | Contents |
| --- | --- |
| [Requirements and traceability](docs/REQUIREMENTS.md) | Assignment coverage, MVP scope and acceptance checks |
| [System architecture](docs/architecture/ARCHITECTURE.md) | Components, data flow, tool boundaries and recovery |
| [Agent workflow](docs/architecture/WORKFLOW.md) | State, actions, transitions and completion rules |
| [Database design](docs/architecture/DATABASE.md) | Entities, constraints, transactions and data retention |
| [API design](docs/api/API_DESIGN.md) | Routes, permissions and response contracts |
| [Implementation roadmap](docs/ROADMAP.md) | Seven calendar days, evaluation plan, risks and repository layout |
| [Decision log](docs/decisions/DECISION_LOG.md) | Alternatives, proposed choices and trade-offs |
