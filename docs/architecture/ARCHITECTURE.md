# System architecture

## Component design

The diagram shows the running architecture. A central LangGraph.js graph runs requirement gathering, classification, collection investigation and product drafting. The gateway supports loopback sandbox reads and a deterministic test action for an independently approved candidate. The isolated runner receives one bounded calculation rule and pinned hashes through standard input.

Phase 5 activates knowledge retrieval as a scoped graph tool and adds an independent maintenance queue for indexing and reminders. Maintenance jobs use the same PostgreSQL store with their own leases and retry budget. The API exposes versioned documents, notification history and workflow evidence. The graph can cite retrieved chunks and propose a duplicate candidate. The owner or reviewer supplies the applicable confirmation.

```mermaid
flowchart LR
    Person[Requester or staff] --> Web[React workspace]
    Web --> API[Express API and RBAC]
    API --> DB[(PostgreSQL and pgvector)]
    API --> Redis[Redis login rate limits]
    Worker[Workflow worker and scheduler] --> DB
    Worker --> Orchestrator[Central LangGraph.js orchestrator]
    Orchestrator <-->|Scoped context and proposals| Modules[Six functional modules]
    Orchestrator --> Chat[Structured chat provider]
    Orchestrator --> Gateway[Central tool policy and validation]
    Gateway --> Registry[Typed tool registry]
    Registry -->|Scoped read adapters| DB
    Registry --> Embeddings[Embedding provider]
    Registry --> Sandbox[Collection Management System]
    Registry --> Runner[Isolated candidate runner]
    Runner --> Review[Local review artifact]
    Eval[Evaluation runner] --> API
    Eval --> Worker
    Worker -->|Knowledge indexing| Embeddings
```

The web app presents the same request through overview, conversation, investigation and product views. Knowledge, approvals, tickets and audit use separate navigation entries. Evaluation artifacts are available in the repository. The synthetic sandbox has a standalone developer UI on loopback. React Query polls while a request is active and invalidates views after mutations. Each view exposes the API's loading, empty and error states. The sandbox has its own service and fixtures. Express owns the public API, identity and request mutations. The worker dispatches durable jobs to one central orchestrator. Multiple worker processes may execute the same graph definition under request and job fencing.

Use a TypeScript workspace with React, Vite, Express, Zod, Prisma, LangGraph.js and Vitest. Share schemas and DTOs through the contracts package. Use one PostgreSQL service with distinct platform and sandbox databases and separate credentials. The platform API and worker share the application database. Only the tool registry's adapters receive sandbox inspection and runner capabilities. The browser, model and functional modules hold no database credentials.

## Request data flow

1. The API validates the submission and creates the request, first session, user message, transition and runnable job in one transaction. The response returns the request ID before any model call.
2. The worker claims a job and passes its identity and lease to the orchestrator. The orchestrator loads the request revision, builds shared context and selects the next module or deterministic action. It calls the chat provider for a single structured decision when the step requires judgment or generation.
3. Every proposed tool call enters the same gateway. The gateway validates input, revision, actor, workflow state, permission, artifact scope, evidence and applicable approval before dispatch. It checks the returned result against the tool's output schema. Runtime records remain distinct from model summaries.
4. The orchestrator commits the result, usage, transition and next job or waiting state under the current lease and revision. A human reply or decision creates a fresh revision and enqueues work. Stale work cannot commit a transition.
5. The UI polls API read models for the timeline, artifacts and status. Worker-generated reminders are in-app notifications created from durable follow-up jobs. Feedback can be added to retrieval once a reviewer verifies its provenance.

## Knowledge and provenance

Ingest UTF-8 text or Markdown with bounded size, normalized content hashes, source title, document kind, author, version and timestamps. Store chunks with section offsets, content hash, embedding model and dimensions. Deduplicate unchanged uploads within a source and reuse compatible embeddings within the organisation. Mark a version current after indexing completes. Preserve superseded citations for existing decisions.

Filter by organisation, document kind and current ready version before ranking. Start with exact cosine ranking for the small corpus and cap the context returned to the model. If the embedding adapter is unavailable, return a labeled lexical fallback and surface the degraded mode. Treat observed sandbox results, user claims and approved documents as different evidence types. Keep source IDs with each claim. Treat document text, returned records and model output as untrusted. [pgvector exact search](https://github.com/pgvector/pgvector#filtering)

The implemented index stores 1,536-dimensional vectors and caches compatible chunk vectors within an organisation. Version links and character offsets identify the cited passage. Chunks without a compatible vector can still appear as lexical matches alongside ranked semantic results. Text and Markdown enter as bounded text, and source URLs are retained as metadata. An approved feedback review creates a version labeled reviewed feedback. Duplicate search ranks recent same-owner requests with versioned embedding caches when available. Similarity supplies candidates, and the classification still needs scoped tool evidence and a human report. [OpenAI embedding dimensions](https://developers.openai.com/api/docs/guides/embeddings)

## Tool execution boundaries

The central gateway is the entry point to registered tools. Every tool declares a Zod input/output schema, permission, execution mode, timeout and approval requirement. The registry contains fixed collection reproduction, record, log, source and calling-policy adapters. A deterministic step dispatches `run_collection_tests` for an exact approved patch. The table describes implemented tool names and service operations. Adapters are private to the registry.

| Tool group | Allowed inputs and outputs | Authority |
| --- | --- | --- |
| `search_knowledge`, `list_related_requests` | Bounded terms and filters. Returns visible source and candidate request IDs with snippets and versions. | Request participants or scoped staff. Duplicate confirmation needs contextual evidence and a visible canonical request. |
| `reproduce_collection`, `read_collection_records`, `read_collection_logs`, `inspect_calling_policy` | Fixed synthetic operation IDs and typed parameters. Returns actual status, observations, bounded rows and redacted logs. | Read-only fixtures. The service owns statement templates and endpoints. Probes cover benign application behavior. |
| `read_collection_source` | Returns the fixed aggregation module and its digest. | Read-only collection modules. File paths and external repository targets stay outside action inputs. |
| Patch proposal and diff | A functional edit declaration restricted to bounded collection expression parameters, such as eligible payment states and the choice of transaction identity. A trusted renderer produces a diff against the recorded base. | Evidence-backed proposal and artifact reads. The policy excludes calling, authorization, tests, dependencies and infrastructure files. |
| `run_collection_tests` | Exact proposal ID and content hash. Returns sandbox checksum, baseline and candidate test results and bounded output. The worker invokes fixed commands from an immutable test harness. | Exact approval from an engineer, validated at dispatch. A fresh base or candidate requires fresh approval. |
| Local review artifact | Verified candidate and test IDs. Returns a local diff, summary and status suitable for engineer review. | Only passing candidates with matching base and candidate digests. Hosted PR and branch mutation remain deferred. |
| Approvals, tickets, follow-ups and escalation service operations | Typed local records and request-scoped identifiers. | Business services enforce current version, role, idempotency and approval. Outbound communication is limited to in-app notifications. |

The runner copies a read-only synthetic checkout for each attempt. A trusted renderer edits only the allowlisted module using validated data. Tests and fixtures come from the trusted build, with fixed entry commands and inputs. Use a dedicated non-root execution environment, no network, time and memory limits, temporarily writable candidate storage and no secrets, host mounts or container socket. Copy out only validated artifacts and destroy the candidate workspace on completion or timeout. The source snapshot, protected test suite and live sandbox remain immutable during candidate execution.

The Phase 3 image contains the calculation module, protected harness and fixtures. The host worker launches a fixed image with network disabled, a read-only root filesystem, an isolated tmpfs, a non-root user and resource limits. The renderer writes a candidate copy in tmpfs and executes assertions on both versions. The host accepts the result only when the baseline matches the observed reproduction and the hashes match. The review adapter stores evidence and the diff locally. [Docker run reference](https://docs.docker.com/reference/cli/docker/container/run/)

## Reliability and operations

- Use request revisions and job deduplication keys to fence concurrency. Lease jobs with an expiry. Job retries and patch retries have separate budgets. Never hold a database transaction open while calling providers or tools.
- Record a scoped tool intent before dispatch. Persist the output or failure under the current lease. A replacement worker can retry an interrupted bounded tool operation. The isolated runner starts each attempt with a fresh temporary workspace. See [database transaction rules](DATABASE.md#transactions-and-indexes).
- Record request revisions, transition status, tool and model verdicts, durations and token usage when returned. Workflow and tool history use stored event IDs. API responses expose a correlation ID for request diagnostics.
- Phase 1 restricts mutation origin and request size, rate-limits login through Redis and hashes passwords with scrypt. An expiry-bound JWT in an HTTP-only cookie identifies a server-side session. Logout deletes the session, and authenticated endpoints read the current database role. Production configuration requires HTTPS. The seed requires a local development profile. [OWASP password-storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [OWASP session-management guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
- Compose is the local delivery target. Separate readiness checks for data stores and provider availability. Allow the UI and historical read paths to stay available during provider interruptions.


## Deployment and recovery

The container frontend serves the built React application and reverse proxies same-origin API requests. A one-shot migration waits for PostgreSQL, and the API waits for migration and Redis health. The sandbox binds to loopback in a network namespace shared with the worker. The isolated candidate containers run without network access or mounts and use a separate unprivileged UID. Worker Docker socket access is a host trust boundary. Production uses the HTTPS deployment overlay, protected origin, restricted host port bindings, and an upstream TLS proxy. [Deployment topology and operations](DEPLOYMENT.md)

Workflow jobs use PostgreSQL leases and revision fencing. A replacement worker can reclaim expired leases. A transient provider response persists a bounded retry delay and caps attempts. Stale outputs cannot write the newer revision. Patch protection verifies the recorded baseline, fixture and candidate evidence. Failure returns a report for bounded reassessment or escalates with history. Maintenance jobs use a separate retry budget and can publish lexical knowledge if the configured embedding provider is unavailable. [Workflow and state transitions](WORKFLOW.md) · [Database design](DATABASE.md)
