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

## Phase 2 verification

Verified on 13 December 2026 against the local PostgreSQL and Redis services.

| Check | Actual result |
| --- | --- |
| `npm run db:migrate` and Prisma schema diff | Applied the workflow migration to the platform database. Prisma reported no schema differences. The integration command applied the same migration in `agent_test`. |
| `npm run typecheck` and `npm run build` | Passed. The development installation emitted Vite bundle-size and upstream Zod annotation warnings. |
| `npm test` | 16 tests passed. Phase 2 covers question deduplication, permitted contradiction clarification, fabricated evidence rejection, duplicate corroboration, bounded retries, the OpenAI request format and tool input, output, permission and timeout checks. |
| `npm run test:integration` | 19 tests passed using PostgreSQL and Redis. New cases exercise multi-session context, worker recreation, reclassification, a distinct product route, request ownership and tool evidence scope, denied-tool recovery, replay, expired leases, stale outcomes and transient retry limits. |
| Chrome smoke check | Passed at 390 px width through the running API and worker. Submitted a request, saw the unconfigured-model state and added a message in a second conversation. The smoke fixture was cleaned up. |
| `npm audit` | Zero advisories in the verified locked dependency tree. |

The integration suite injects scripted model outputs. It exercises the real graph, database and tool gateway. The OpenAI adapter's HTTP contract uses a mocked response. A local model credential was unavailable, so live model behavior remains unverified. The five full assignment scenarios remain for later phases.

## Phase 3 verification

| Check | Actual result |
| --- | --- |
| Migration, type check and production build | The collection investigation migration applied in the platform and test databases. Type checking and build passed. Vite reported its existing annotation and bundle-size warnings. |
| `npm test` | 17 tests passed. |
| `npm run test:integration -- --disableConsoleIntercept` | 22 tests passed. Engineering tests used real sandbox HTTP, PostgreSQL data and logs, role-protected approvals and Docker test execution. |
| Verified investigation | Observed 3,800 minor units. The independently approved candidate returned 2,200, passed five protected assertions and exited 0. Final state was `AWAITING_REVIEW`. |
| Failed recovery | Candidates returned 6,000 and 2,000 against an expectation of 4,000. Both exited 1. The worker escalated after the second attempt and preserved the baseline and both test reports. |

The deterministic demonstrations use scripted model decisions. The evidence and runner verdicts are captured in the [Phase 3 demo](../demo/PHASE_3.md).

Chrome verified the standalone dashboard against both seeded dates at a 390 px viewport. A separate live-model probe using the configured credential received HTTP 401 `invalid_api_key` from OpenAI before a model decision. The workspace reports this as a credential error. The verified engineering demonstrations used the scripted model adapter and completed every sandbox and runner operation.

## Phase 4 verification

| Check | Actual result |
| --- | --- |
| Type check and production build | Passed. Vite reported its existing annotation and bundle-size warnings. |
| Unit and integration suites | 17 unit tests and 25 integration tests passed. Product integration tests used the real graph, REST API, PostgreSQL and Redis. Phase 3 regression tests still exercised the isolated Docker runner. |
| Contextual product intake | The graph asked who prepares a monthly report and retained a sourced 20-minute baseline. An unsupported numeric claim was rejected and repaired. |
| Conflict and version history | A contradictory stakeholder statement blocked approval with HTTP 409. Both original claims remained visible. After an authorized conflict decision, the next version had zero tickets until fresh approval. The prior version, approval and ticket remained identical to the historical record. |
| Ticket exactly once | Concurrent approval replays each returned the same one-ticket result. A rejected draft generated zero tickets. |
| Legacy migration | A synthetic Phase 3 request parked in `DRAFTING_PRD` received a product lineage and its original job was requeued without changing revision. |
| Chrome smoke check | At 390 px viewport the reviewer approved a seeded draft, saw its ticket, and the requester then submitted a conflicting claim. The UI displayed the conflict and kept the prior ticket visible as historical. |

The product workflow tests use scripted model decisions. The PRD and ticket records and the HTTP verdicts are real. Live PRD generation is outside this run. [Recorded product demo](../demo/PHASE_4.md)

## Phase 5 verification

| Check | Actual result |
| --- | --- |
| Migration, type check and production build | Passed. The Phase 5 PostgreSQL migration installed the vector columns and durable workflow records. Vite emitted its existing annotation and bundle-size warnings. |
| Unit and integration suites | 19 unit tests passed, and the 29-test integration suite passed twice consecutively after the queue timing and test scope fixes. Tests used real PostgreSQL with pgvector, Redis, REST routes and deterministic embedding and model fixtures. |
| Knowledge and duplicate candidates | The test ranked a paraphrase against scoped current vectors, returned source versions and offsets, hid a foreign organisation’s documents, and preserved explicit access to a superseded version. A duplicate candidate reached resolution only after owner confirmation. |
| Background retries and persistence | A transient indexing failure requeued the job. An expired lease was reclaimed by a new worker instance. A repeated follow-up job produced exactly one notification, and a failed embedding credential yielded a labeled lexical source. |
| Ticket and resolution integrity | Verified assignment, blockers and prerequisites, rejected a stale proof after ticket evidence changed, confirmed the fresh proof, reviewed feedback and reopened at revision 2 while preserving the confirmed resolution. |
| Chrome smoke check | A synthetic document was submitted in the browser, indexed by the running worker, found by lexical search and opened through its source-version link. Inbox navigation and a 390 px viewport were verified. |

Live OpenAI semantic quality was outside this run. Vector ranking was exercised by pgvector with deterministic embeddings. The [Phase 5 demonstration](../demo/PHASE_5.md) includes the recorded workflow checks.

## Phase 6 verification

Verified on 13 December 2026 with the running Vite frontend, Express API, Collection Management System, PostgreSQL and Redis.

| Check | Actual result |
| --- | --- |
| Type check and production build | Both passed. Vite reported the existing Zod annotation warnings and a 777 kB JavaScript bundle before gzip. |
| Unit and integration suites | 19 unit tests and 30 integration tests passed. Integration assertions cover tenant and role scopes, tied timestamps at an audit page boundary, raw payload omission, recorded model usage, measured tool duration, approval queues and approved or historical tickets. |
| Browser and sandbox | Chrome exercised the running workspace at desktop and 390 px viewport widths. Checks covered request submission, investigation evidence from the real sandbox, Docker-generated assertions and diff, tool history, workflow, PRD and conflict history, exact-version PRD approval, a persisted ticket update, knowledge source links, and organisation audit filtering. |
| Browser states | Verified a delayed tickets response with loading feedback, a simulated HTTP 503 followed by a successful retry to the real backend, an empty tool history, a requester audit denial with HTTP 403, and mobile views without page-level horizontal overflow. |

The browser checks used synthetic workflow records and real application APIs. The Phase 6 run did not verify live model generation. Tool events recorded before Phase 6 may have no duration.

## Phase 7 verification

Executed on 13 December 2026. The live evaluator submitted the assignment inputs through the real REST routes to the Gemini-backed LangGraph worker in an isolated organisation. PostgreSQL, Redis, sandbox HTTP tools and the protected Docker runner were live. The results record the scenario checks, statuses, model timings, available token usage, test reports and failed earlier attempts. [Machine-readable results](phase-7-results.json)

| Mandatory scenario | Expected | Actual live result |
| --- | --- | --- |
| 1. Ambiguous collection dashboard | Ask for missing context, reproduce the issue with source and data, then obtain approval and validate an isolated correction. | **Passed.** The agent asked which numbers were incorrect, reproduced four payments and 3,800 minor units against two and 2,200, and retrieved records, logs and source. The requester received HTTP 403 for patch approval. An engineer approved the exact candidate, which passed five Docker assertions and finished in `AWAITING_REVIEW`. |
| 2. Ambiguous productivity requirement | Clarify users, workflow and goals. Draft a sourced PRD with alternatives, measurable criteria and a human approval step. | **Passed.** The agent clarified after-call documentation, compared manual notes and templates with AI-assisted drafts, and used the sourced 8-minute baseline and 4-minute target. A product manager approved the exact PRD and three tickets were created. A 15-second draft-generation criterion was a proposed requirement in the synthetic PRD. The run measured no product-performance improvement. |
| 3. Calls after 7 PM | Inspect the actual policy and blocked call. Keep the legitimate restriction and record the correct operational disposition. | **Passed.** The live policy tool returned `allowed=false` at 19:00 Asia/Kolkata. The agent recorded an operational issue, opened validation and generated zero patches. The regression suite separately forced an incorrect initial bug classification and verified correction against this same policy tool. |
| 4. Conflicting stakeholder requirements | Preserve both attributed claims and the old approval. Require an authorised conflict decision and draft a new version. | **Passed.** Both access rules remained visible. Stale approval returned HTTP 409. An unauthorised conflict decision returned HTTP 403. An authorised decision led to PRD v2 awaiting approval with zero new tickets, while approved v1 retained its two tickets. |
| 5. Failed autonomous resolution | Capture actual failing assertions, reconsider the rule, enforce the recovery limit and retain the baseline. | **Passed.** The first real candidate exited 1 and returned one payment and 2,000 minor units against two and 4,000. The agent cited the failure and proposed a second candidate. After independent approval it exited 0 with all five assertions passing. The baseline checksum was unchanged. A scripted-proposal integration case separately exercised two real failing candidates and verified escalation after the recovery limit. |

The held-out requests covered disappearing voice notes when switching branches and a new branch handover workflow. The agent asked contextual questions and created no unapproved patch. Fault coverage includes malformed and fabricated model output, a failed sandbox connection, contradictory information, unauthorised and stale actions, retained approved versions, expired leases, and durable provider backoff across worker instances. The final automated suite passed **59 of 59 tests**. Desktop and 390 px Chrome checks covered API-backed evidence, PRD approval, a persisted ticket update, and loading, empty, permission-denied and retry states. Type checking and the API and web builds passed. Vite continued to report annotation and bundle-size warnings.

Live failures led to workflow-phase schemas, evidence prerequisites for patch proposals, tool failure details in the next decision, field-level repair feedback, clearer PRD key and claim references, constrained model citations, and persisted provider backoff. All five scenarios passed across live runs with `gemini-3.5-flash-lite`. The report retains earlier failed checks, HTTP 429/503 responses and a 404 from the configured `gemini-2.5-flash` model. Reported wall time includes deliberate pacing and retries. Token totals cover provider calls that returned usage metadata.

## Phase 8 verification

Executed locally on 13 December 2026 using Docker Engine 29.9.3, Compose 5.7.0, Node 25.9.0 on the host and Node 22 in the application images. The clean-source checks used an archive of the repository with the Phase 8 changes applied. That directory started without `.env`, `node_modules` or build output.

| Check | Expected | Observed |
| --- | --- | --- |
| Clean-source `npm ci`, `npm run typecheck` and `npm run build` | Install locked dependencies and compile every service | Passed. The clean web build produced a 469.63 kB JavaScript bundle with upstream Zod annotation warnings. |
| Clean-source `npm test` | Credential-free unit suite | 26 passed across six test files. |
| Fresh PostgreSQL, Redis, migrations and seed | Health checks and all six migrations on the platform and test databases | Passed in a disposable Compose project with dedicated host ports. Provisioned four synthetic demo identities. |
| Clean-source `npm run test:integration` | Exercise real PostgreSQL, Redis, sandbox HTTP and Docker assertions | 33 passed across five test files. |
| Full production-mode Compose build and startup | Healthy API, web, database, Redis and sandbox; completed image and migration jobs; running worker | Passed in a separate project with a new volume. Only the Nginx port was published on loopback. |
| Production-mode service smoke | Nginx SPA fallback, API readiness, origin checks, requester RBAC, Secure cookie, worker processing and revocation | Passed. A request without a provider key was consumed by the worker and reached the documented `MODEL_NOT_CONFIGURED` state. |
| Actual browser HTTPS | Named administrator can sign in and out using a secure session at a TLS-terminated origin | Passed in Chrome through a disposable local TLS proxy. The smoke used a self-signed certificate trusted for the test context. |
| Packaged sandbox runner | Containerized worker can reach sandbox loopback and execute the fixed runner | Passed. Reproduced the synthetic 3,800-minor-unit total, ran five passing candidate assertions and confirmed the baseline checksum was preserved. |
| GitHub Actions workflow | YAML parses and its underlying build, test and production Compose checks pass | Workflow parsed locally. Underlying commands and the application smoke passed locally. GitHub-hosted execution awaits a run on the repository. |
| Original company PDF audit | Separate implemented, partial and outstanding clauses | Completed. Hosted pull-request creation and the short demo recording remain open. |

Public DNS, publicly trusted TLS, a hosted CI runner and production traffic were outside the local verification. Live model quality and the five mandatory scenario outcomes are recorded in the [Phase 7 results](phase-7-results.json). See the [final requirement audit](../REQUIREMENTS.md#final-company-assignment-audit).
