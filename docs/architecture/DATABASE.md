# Database design

Use Prisma migrations for the application schema and reviewed SQL migrations for the vector extension, fixed-dimension vector column and specialized indexes or constraints. The initial organisation is seeded. Use UUID primary keys, UTC timestamps and explicit organisation-scoped foreign keys whenever data joins across requests or artifacts.

Phase 1 migrates `Organisation`, `User`, `Membership` and `Session`. Each session references a membership and has an expiry. The membership carries the active flag and organisation role. Password hashes live on the user, and normalized emails are unique. Compose enables pgvector when the application databases are initialized. The sandbox and platform connect as separate roles to separate databases. The diagram and table below cover the target schema.

Phase 2 adds `WorkRequest`, `Conversation`, `WorkMessage`, `IntakeNote`, `ClassificationRevision`, `WorkEvent` and `AgentJob`. Request ownership references an organisation membership. Message and note foreign keys enforce that sessions and source messages belong to the request. Unique keys protect intake replay and limit classification and job records to one per revision. Model spends, job leases, workflow events and classification revisions survive process restarts.

Phase 3 adds `PatchProposal` with immutable candidate inputs, evidence IDs, approval actor and test report. Each request permits two distinct candidates. Policy findings can append a second classification within the same intake revision. The sandbox has separate customer, agent, payment and calculation log tables. Duplicate transfer references are deliberate fixtures and have distinct row IDs.

Phase 4 adds a `ProductDocument` lineage per product request, explicit `ProductParticipant` access, immutable `ProductClaim` statements, paired `ProductConflict` records and an append-only `ConflictResolution` for each pair. A `PrdVersion` stores the structured content and copies the selected claims as an attributed snapshot. A version has at most one `PrdDecision`, and `EngineeringTicket` is unique per version and functional requirement. The request row lock serializes product input and approvals. The version decision and its tickets share one transaction. A data migration resumes legacy product handoffs at their original revision.

Phase 5 adds `KnowledgeDocument`, `KnowledgeVersion`, `KnowledgeChunk`, `RequestSearchEntry`, `RequestFeedback`, `FollowUp`, `MaintenanceJob`, `Notification`, and `ResolutionRecord`. A document row lock protects version numbers and publication order. Chunk vectors are pinned to the embedding model, and request vectors are cached against the source-text hash. The maintenance job is unique per kind and subject. Notification delivery and its recipient record commit together, with a unique job ID to prevent duplicates. Ticket revisions protect status and blocker updates; resolution digests bind to exact ticket or investigation evidence.

```mermaid
erDiagram
    ORGANISATION ||--o{ MEMBERSHIP : grants
    USER ||--o{ MEMBERSHIP : holds
    ORGANISATION ||--o{ REQUEST : owns
    REQUEST ||--o{ CONVERSATION : contains
    CONVERSATION ||--o{ MESSAGE : contains
    REQUEST ||--o{ TRANSITION : records
    REQUEST ||--o{ CLASSIFICATION : classifies
    REQUEST ||--o{ EVIDENCE : links
    REQUEST ||--o{ APPROVAL : requests
    REQUEST ||--o{ INVESTIGATION : investigates
    INVESTIGATION ||--o{ PATCH_ATTEMPT : tries
    PATCH_ATTEMPT ||--o{ TEST_RUN : verifies
    REQUEST ||--o| PRD : specifies
    PRD ||--o{ PRD_VERSION : versions
    PRD_VERSION ||--o{ TICKET : authorizes
    REQUEST ||--o{ CONFLICT : raises
    REQUEST ||--o{ JOB : schedules
    ORGANISATION ||--o{ KNOWLEDGE_DOCUMENT : owns
    KNOWLEDGE_DOCUMENT ||--o{ DOCUMENT_VERSION : versions
    DOCUMENT_VERSION ||--o{ CHUNK : indexes
```

| Area | Tables and records | Key constraints |
| --- | --- | --- |
| Identity | `Organisation`, `User`, `Membership`, `RequestParticipant` | Unique normalized email and membership per org/user. Roles are enum values. Participant rows grant explicitly shared request access. |
| Intake and workflow | `Request`, `Conversation`, `Message`, `WorkflowTransition`, `ClassificationRevision` | Request owns status, latest revision, work generation, creator and durable step and model counters. Transitions store actor, trigger and before/after states. Classifications and messages are append-only and indexed by request or session and sequence. The graph builds its working context from these authoritative records. |
| Context | `ContextItem`, `Evidence`, `EvidenceLink` | Context items carry kind, canonical slot, content, state and supersession link. Evidence records carry provenance, capture time and source version. Links pair evidence with claims, classifications and artifacts using scoped relations. |
| Engineering | `Investigation`, `Hypothesis`, `ToolExecution`, `PatchAttempt`, `TestRun`, `ReviewArtifact` | Record each hypothesis decision, elapsed tool time, result status and sanitized result. Attempts carry base and candidate digests, limits and diff references. Test rows link to attempts and retain immutable verdicts. Review records store adapter type, reviewed digests and optional external reference for a later hosted connector. |
| Product | `PRD`, `PRDVersion`, `StakeholderRequirement`, `RequirementConflict`, `ConflictDecision`, `Ticket`, `TicketDependency` | One PRD lineage per request with unique sequential versions. PRD sections use a validated typed payload. Each conflict cites statements, actors and affected section. Preserve prior versions and resolved conflicts. Unique ticket key per approved PRD version and planned ticket. Dependencies use directed links and reject cycles. |
| Approvals | `Approval`, `ApprovalDecision` | Store requesting actor, required capability, requested action, timestamp, status and exact artifact/context bindings. Decision records include human actor, reason and timestamp. Unique action claim prevents reuse across operations. |
| Ownership | `Job`, `Notification`, `Feedback` | Jobs include type, payload version, scheduled time, lease, run attempt and unique deduplication key. Follow-ups are a job type. Notifications deduplicate on job/recipient. Feedback includes source, review status, reviewer and relevant artifact version. |
| Retrieval | `KnowledgeDocument`, `DocumentVersion`, `DocumentChunk`, `RequestSearchEntry` | Document lineages have one effective version per source. Chunk stores ordinal, offsets, content hash and embedding metadata. Request search entries use a bounded summary, revision and scoped visibility. Review status gates reusable feedback. |
| Telemetry and evaluation | `AuditEvent`, `LLMUsage`, `EvaluationRun`, `EvaluationResult` | Audit events append scoped actor, correlation ID, request revision, graph node, transition or action ID and redacted routing or policy details. Usage records model, request, duration and nullable tokens/cost. Evaluation rows store case identifiers, run mode, measured values and assertion results. |
| Collection sandbox | `Customer`, `Payment`, `CollectionAgent`, `CallingRule`, bounded `ApplicationLog` records | Separate credentials. Fixtures include intentional duplicate external transaction identifiers. Amounts use integer minor units. Date filters identify timezone and interval boundaries. Maintain an immutable fixture snapshot ID for each candidate test. |

## Transactions and indexes

- Create the request, first message, audit event and dispatch job atomically. Replies and decisions atomically increment the relevant revision, invalidate affected approval scopes and enqueue the next step. An API idempotency key is scoped to actor and operation and bound to the body digest.
- Claim a due job in a brief transaction using an ordered row lock with `SKIP LOCKED`, record the lease expiry and increment the fencing token. Complete only under the current lease token and intended request revision. Reclaim expired jobs. This lock pattern is for job dispatch. UI reads use ordinary scoped queries. [PostgreSQL SELECT locking clauses](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)
- Give every committed side effect a stable action key. Store intents before external work and commit outcomes, audit events and next steps under a fence. For local review artifacts, stage by action key and publish the reference only after the fenced write succeeds. A provider call can be repeated after loss of a lease. Durable tool outcomes and notifications stay deduplicated.
- A PRD approval and ticket enqueue transaction locks the request and artifact version, checks unresolved conflicts and uses unique ticket keys. A conflicting update can block or supersede pending approval and pause affected delivery. Use the same transactional pattern for approval consumption.
- Index organisation/status/date for request listings, request/date for activity, organisation/status/date for approvals and state/due time for jobs. Use foreign keys and transaction-level checks for request-scoped artifact relations. Store schema-validated JSON for compact artifact bodies and dynamic tool data. Keep authorization, lookup and ordering fields relational.
- Persist only bounded sanitized tool output and user-visible rationale. Store artifact size and hashes. Full provenance depends on access-controlled source records. Truncate temporary logs and expire disposable candidate data. Make retention periods configurable and cover them in deployment docs.
