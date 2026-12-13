# Autonomous AI Product & Engineering Agent

This project provides an internal request workspace for business, product and engineering teams. A requester describes a problem in natural language. The agent gathers context, retrieves evidence and advances a persistent workflow. People approve versioned decisions and review verified sandbox changes.

The React web app supports sign-in, a scoped administrator directory and a request workspace. The Express API uses PostgreSQL for identity, revocable sessions, conversation history and workflow jobs. Redis rate-limits sign-in and intake. The separate Collection Management System service has its own database credentials and health endpoints.

Phase 2 adds a central LangGraph.js orchestrator with requirement-gathering and classification modules. It asks context-specific questions, routes requests, records new classification revisions and can look up related requests through the shared tool gateway.

Phase 3 adds a synthetic Collection Management System and an engineering investigation workflow. The worker can gather evidence, propose a typed collection correction and submit an independently approved candidate to an isolated Docker test runner.

Phase 4 adds product intake, versioned PRDs, stakeholder claims and conflict decisions. An authorized approval creates local engineering tickets for the exact reviewed PRD version.

Phase 5 adds document ingestion, attributed search, reviewed feedback, duplicate candidates, ticket tracking and resolution confirmation. A separate PostgreSQL-backed maintenance queue indexes documents and delivers requester reminders.


Phase 6 adds responsive request, engineering, product and approval views, plus tickets, knowledge and audit. Phase 7 adds live scenario evaluation and fault-injection regressions. Phase 8 adds container deployment and CI. The stack uses React/Vite, Express, LangGraph.js, Prisma, PostgreSQL/pgvector, Redis, Vitest and Docker. [System architecture](docs/architecture/ARCHITECTURE.md)


## Demonstration videos

These five recordings follow the assignment scenarios from intake through human review and recovery.

### 1. Ambiguous dashboard bug

The agent asks for missing details, reproduces the incorrect collection totals, gathers sandbox evidence, and sends a proposed fix for engineer approval and isolated testing. [Watch video 1](https://drive.google.com/file/d/1hIbuJ4vYVsCxY21AoZn5tV3_dAJjzwj0/view?usp=drive_link)

### 2. Ambiguous productivity request

The agent clarifies which work slows down collection agents and turns the answers into a product requirements document with alternatives, measurable targets, and an approval step for generating engineering tickets. [Watch video 2](https://drive.google.com/file/d/1PMxjp8UkXIQKneUvj2eFxJyjPXv5r_8J/view?usp=drive_link)

### 3. Calls after 7 PM

The agent checks the sandbox calling policy and uses the result to determine whether the reported restriction is intended. [Watch video 3](https://drive.google.com/file/d/1xXAAvKk4BnMQ54yGAFKBofmGc8mzNNlX/view?usp=drive_link)

### 4. Conflicting stakeholder requirements

Two stakeholders disagree about who may download a monthly CSV. The workflow preserves both statements and the original approval while a product reviewer resolves the conflict for the next PRD version. [Watch video 4](https://drive.google.com/file/d/1Y0Oq4vEPEd864jGhJ3LX7s0TtFYUHlKn/view?usp=drive_link)

### 5. Failed candidate and recovery

The workflow shows how a failed sandbox test informs the next candidate, how independent approval gates another attempt, and how the system limits retries. [Watch video 5](https://drive.google.com/file/d/1SuvGymn3NE22iXHoRdFaL3YVpTYm4yBb/view?usp=drive_link)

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


## Run with Docker Compose

The full-stack overlay builds the frontend, API, worker, sandbox and runner. A one-shot service applies migrations before the API starts. Use the local environment created above, then run:

```sh
docker compose -f docker-compose.yml -f compose.app.yml --profile apps up -d --build --wait web worker
docker compose -f docker-compose.yml -f compose.app.yml --profile apps run --build --rm --no-deps seed
```

Open [http://localhost:8080](http://localhost:8080). If `WEB_PORT` changes, set `CONTAINER_WEB_ORIGIN` to the matching browser origin. For Docker on Linux, set `DOCKER_SOCK_GID` to the group ID shown by `stat -c '%g' /var/run/docker.sock`. Set `DOCKER_SOCKET_PATH` if your daemon uses a different socket. The worker's Docker access requires a dedicated trusted host or VM for this synthetic sandbox. [Deployment guide](docs/architecture/DEPLOYMENT.md)

The production overlay requires a public HTTPS origin, removes PostgreSQL and Redis host ports, and expects a host TLS reverse proxy. See the deployment guide for secrets, administrator provisioning, validation and shutdown. The demo seed is for synthetic environments. [Assignment audit](docs/REQUIREMENTS.md#final-company-assignment-audit) · [Demonstration script](docs/demo/DEMO_SCRIPT.md) · [Known limitations](docs/LIMITATIONS.md)


### Try the request workspace

Set `GEMINI_API_KEY` in your local `.env` to use Gemini for live decisions. `GEMINI_MODEL` defaults to `gemini-3.5-flash-lite`. With the Gemini key empty, the worker can use `OPENAI_API_KEY` and `OPENAI_MODEL` (default `gpt-4o-mini`). `npm run dev` starts the API, worker, sandbox and web app. Existing installations should run `npm run db:migrate` before starting the services.

Sign in and choose **New request** from the overview or Requests. Submit a brief problem statement. If the worker asks a question, send a reply or select **Start a new conversation** to add information across sessions. **Classification history** shows each revision and its evidence. With no key configured, the worker records `MODEL_NOT_CONFIGURED`, and the request history remains available. [Gemini structured outputs](https://aistudio.google.com/docs/structured-output) · [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)

### Investigate the collection sandbox

Open [Collection Management System](http://127.0.0.1:4101) for daily and overall totals, payment records, agent productivity, policy and calculation logs. Seed data is installed automatically in the sandbox database. Run `npm run sandbox:reset` to reset local synthetic payments and logs.

As the requester, report that the dashboard for **2026-03-31** shows four transactions and 3,800 minor units when you expect two and 2,200. Open **Approvals** with the engineer account to review the evidence and approve a candidate for isolated testing. The request’s **Investigation** tab shows the evidence, highlighted diff, assertion results, and local review artifact. **Tool history** shows the recorded requests and tool results. [Phase 3 demo](docs/demo/PHASE_3.md)

### Review a product request

Submit a feature or enhancement through **Requests**. Use the conversation to answer product questions. Open **Product requirements** to see the generated PRD, grant access to another organisation member, or submit an attributed requirement. Use a shared topic such as `report_access` for related statements.

The product-manager account can resolve conflicts and approve or reject the current version. A later statement makes any earlier draft ineligible for approval, and unresolved conflicts block new tickets. Approved versions and their tickets remain visible in history. [Phase 4 demo](docs/demo/PHASE_4.md)

### Search knowledge and manage delivery

Use **Knowledge base** to search indexed text and Markdown and inspect the exact cited version. Administrators can ingest documents and reindex existing versions. Product managers and administrators can review stakeholder feedback for publication to the organisation’s knowledge base. **Inbox** shows due follow-ups.

Use the **Workflow** tab of a request to assign an owner, schedule a reminder, validate the current evidence, confirm a resolution, or reopen the request. Approved product versions expose ticket status, blockers, dependencies and completion evidence. A reopened request preserves earlier decisions and confirmations. [Phase 5 demo](docs/demo/PHASE_5.md)

Set `KNOWLEDGE_EMBEDDINGS=gemini` to use your existing `GEMINI_API_KEY` for semantic indexing, retrieval and duplicate detection. `GEMINI_EMBEDDING_MODEL` defaults to `gemini-embedding-001`. Restart the API and worker, then use **Reindex** in **Knowledge base** for documents indexed before the switch. Reindexing and search send the relevant document text and queries to Google. Search uses 1,536-dimensional vectors and retains lexical fallback. Set `KNOWLEDGE_EMBEDDINGS=disabled` for lexical search or `openai` with a valid `OPENAI_API_KEY` for OpenAI embeddings. [Gemini embedding configuration](https://aistudio.google.com/docs/embeddings)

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

### Run the Phase 7 live evaluation

Start the local sandbox, PostgreSQL and Redis, then run the live suite with your configured Gemini key.

```sh
npm run build:packages
npm run db:test:migrate
npm run sandbox:runner:build
GEMINI_MODEL=gemini-3.5-flash-lite npm run evaluate:live -- /tmp/ai-product-phase7-live.json
```

The runner creates synthetic users and requests in the dedicated `agent_test` database. It exercises the actual orchestrator, REST routes and sandbox tools, including approved Docker test runs. It removes its synthetic records after writing the report and exits with an error if any scenario check fails. Set `PHASE7_ONLY=1,3` to rerun selected cases. Case 6 covers held-out requests. [Phase 7 results](docs/evaluations/EVALUATION_REPORT.md#phase-7-verification)

| Planning artifact | Contents |
| --- | --- |
| [Requirements and traceability](docs/REQUIREMENTS.md) | Assignment coverage, MVP scope and acceptance checks |
| [System architecture](docs/architecture/ARCHITECTURE.md) | Components, data flow, tool boundaries and recovery |
| [Agent workflow](docs/architecture/WORKFLOW.md) | State, actions, transitions and completion rules |
| [Database design](docs/architecture/DATABASE.md) | Entities, constraints, transactions and data retention |
| [API design](docs/api/API_DESIGN.md) | Routes, permissions and response contracts |
| [Implementation roadmap](docs/ROADMAP.md) | Seven calendar days, evaluation plan, risks and repository layout |
| [Decision log](docs/decisions/DECISION_LOG.md) | Alternatives, proposed choices and trade-offs |
