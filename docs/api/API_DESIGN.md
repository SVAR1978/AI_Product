# API design

All application routes are under `/api/v1`. The sandbox has a separate private service API with fixed query endpoints. The app exposes only authenticated sandbox views and bounded reproduction operations.

Phase 1 implements API liveness and readiness, auth login/logout/me, and a scoped read-only administrator directory. The sandbox service exposes its own liveness and database readiness on the same health paths. Login and logout require the configured browser `Origin`. The directory accepts an optional `cursor` and returns `meta.nextCursor`. Membership management and the remaining routes below are planned.

Phase 2 adds owner-scoped `GET /requests`, `GET /requests/:id`, `POST /requests`, `POST /requests/:id/conversations` and `POST /conversations/:id/messages`. Detail includes conversations, messages, attributed notes and classification revisions. New request bodies take `{ content }`, and replies take `{ content, revision }`. Writes take a UUID `Idempotency-Key`. Accepted writes return `202` with the request ID, conversation ID and revision. A replay returns `200`. A key reused for different content or a stale revision returns `409`. A new conversation is created together with its first message. Visibility for assigned staff belongs to a later phase.

Phase 3 adds `GET /engineering/approvals` and `POST /requests/:id/patches/:patchId/decision` for engineers and administrators in the request organisation. Decisions carry `{ digest, revision, decision }`. Request detail includes patch proposals, tool evidence and the local review artifact. Staff detail access applies to requests in their organisation with a patch record. The sandbox service exposes `/api/v1/collections`, `payments`, `logs`, `totals`, `directory`, `policy`, `calling` and the fixed aggregation `source` on loopback.

Phase 4 uses `GET /product/requests` and `GET /product/requests/:id` for product artifacts that the caller has access to. The owner or reviewer grants same-organisation access with `POST /product/requests/:id/stakeholders` and an email. Participants submit `{ topic, section, statement, revision }` to `POST /product/requests/:id/claims` with a UUID `Idempotency-Key`. Product managers and admins resolve a conflict at `POST /product/requests/:id/conflicts/:conflictId/decision` with a selected claim, reason and revision. They approve or reject a version at `POST /product/requests/:id/versions/:versionId/decision` with a digest, revision and reason. Open conflicts or stale versions return `409`. An exact replay by the same reviewer returns the original ticket count.

Phase 5 exposes `GET /knowledge/documents`, `GET /knowledge/versions/:id` and `GET /knowledge/search?query=…&kind=…`. Knowledge administrators use `POST /knowledge/documents` and `POST /knowledge/versions/:id/reindex` to enqueue indexing. The workflow API uses `GET /workflow/requests/:id` and scoped mutation subroutes for `assignment`, `follow-ups`, `tickets/:ticketId`, `validate`, `resolve`, `reopen` and `feedback`. Resolution confirmation carries the request revision, proof ID, digest and reason. Feedback reviewers use `GET /workflow/feedback` and `POST /workflow/feedback/:id/review`. Recipient notifications are listed at `GET /notifications` and acknowledged at `POST /notifications/:id/read`.

## Contract

Successful responses use `{ data, meta? }` with an optional cursor for lists. Errors use `{ error: { code, message, details? }, requestId }`. The API returns `X-Request-Id`, uses ISO 8601 UTC timestamps and validates every mutation. Use cursor pagination and bounded filters. Request creation returns `201`. Agent-triggering mutations that enqueue work return `202`. Use `401` for unauthenticated access, `403` for prohibited actions on visible resources, `404` for invisible resources, `409` for stale revisions, conflicts or idempotency mismatches, and `429` for rate limits. Expose safe validation errors in `400` responses.

Require `Idempotency-Key` on creates, message submission, approvals and other repeatable writes. Artifact-sensitive mutations include an expected version or hash. The worker resolves permissions from data at dispatch. Poll request detail and timeline with React Query while active, using a cursor to fetch recent changes.

| Method and route | Request and response | Authorization |
| --- | --- | --- |
| `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | Email/password login, session cookie, session termination, current membership | Login is public and rate-limited. Others use cookie identity. |
| `GET /users`, `PATCH /users/:id/membership` | Scoped directory and audited role or active-state changes | Admin for membership management. |
| `GET /overview`, `GET /requests`, `POST /requests`, `GET /requests/:id` | Scoped counts, filters and pagination, intake body, current state and revision | Requester sees owned or shared requests. Assigned staff and scoped admin can see relevant requests. |
| `GET /requests/:id/conversations`, `POST /requests/:id/conversations`, `GET /conversations/:id/messages`, `POST /conversations/:id/messages` | Session lists, create session, messages and asynchronous user reply | Scoped request participants and assigned staff. |
| `GET /requests/:id/workflow`, `GET /requests/:id/classifications`, `GET /requests/:id/contexts` | Timeline cursor, classification history, facts, assumptions, open questions and evidence links | Scoped request access. |
| `GET /requests/:id/investigations`, `GET /requests/:id/tool-executions`, `GET /investigations/:id/artifacts` | Hypotheses, sanitized results, diffs, review and escalation reports | Assigned engineering staff and admin. Requesters receive scoped summaries in the timeline. |
| `GET /requests/:id/prds`, `GET /prds/:id/versions/:version`, `GET /prds/:id/conflicts`, `POST /conflicts/:id/decisions` | Versioned PRDs, sources and conflicts. Decisions include disposition, affected version and reason. | Scoped product staff decide. Participants may read shared product material. |
| `GET /requests/:id/tickets`, `PATCH /tickets/:id` | Ticket list, status, dependencies, version and acceptance evidence. Ticket creation is an approved workflow action. | Scoped product or engineering staff mutate. Requesters see progress summaries. |
| `GET /approvals`, `POST /approvals/:id/decisions` | Pending and past approvals. Decision includes approve/reject, reason, artifact version and hash. | Policy checks per-action capability and separation of duties where required. |
| `POST /requests/:id/reopen`, `POST /requests/:id/feedback`, `POST /feedback/:id/review` | Reason, supporting evidence and optional validation artifact link. Review marks whether feedback is reusable with explicit provenance. | Scoped requester/staff submit. An authorized reviewer validates feedback. |
| `GET /knowledge/search`, `GET /knowledge/documents/:id`, `POST /knowledge/documents` | Scoped search, source versions and metadata. Ingestion takes UTF-8 content and identifiers and schedules embedding. | Scoped members read. Admin ingests. |
| `GET /notifications`, `PATCH /notifications/:id` | List and mark own notifications read | Recipient only. |
| `GET /audit`, `GET /evaluations` | Audit events, errors, latency, model usage and stored evaluation runs | Admin. Evaluation runner uses a dedicated service identity in demo/test modes. |
| `GET /sandbox/status`, `GET /sandbox/collections`, `GET /sandbox/agents`, `POST /sandbox/reproductions` | Synthetic sandbox status, fixture-backed results and a typed reproduction request | Signed-in users with sandbox access. Reset is a local seed command outside the public API. |
| `GET /health/live`, `GET /health/ready` | Minimal service state. Provider availability recorded separately from database readiness. | Health checks expose minimal public metadata. |

## Implemented Phase 6 reads

Paths below are relative to `/api/v1`. The existing design table above includes planned routes.

| Route | Response and scope |
| --- | --- |
| `GET /workspace/overview` | Counts, recent requests and recent workflow activity for requests the member owns or is assigned. Unread follow-ups are recipient-scoped. Review counts depend on the caller’s grants. |
| `GET /requests/:id/tool-history?cursor=` | Recorded tool intent, result, test and review events. Uses the same visibility rule as request detail. |
| `GET /product/requests?review=pending` | Product-reviewer queue for PRD approvals and open requirement conflicts in the caller’s organisation. |
| `GET /tickets?status=&cursor=` | Approved-version tickets using product-document visibility. Each result identifies its originating version and indicates whether it is historical. |
| `GET /audit?group=&cursor=` | Administrator-only workflow events for the caller’s organisation. Supported groups are `workflow`, `tools`, `product` `failures` and `model`. |

Tickets and event history return 30 records per page with `meta.nextCursor`. Cursors are scoped to the same access rules and filters as the page. Audit and tool history project recorded event metadata and approved scalar detail fields, including recorded durations and model token counts when available. Investigation evidence and exact-version approvals use their existing scoped APIs.

Implement domain routes incrementally with shared schemas. Generate or maintain an OpenAPI description from implemented contracts before submission. Registered tool calls from public routes, such as sandbox reproduction, pass through the same central permission and validation gateway as workflow and background calls. Clients have no raw tool execution endpoint.
