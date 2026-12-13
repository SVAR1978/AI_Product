# HTTP API reference

The platform base path is `/api/v1`. The web client and platform API share an origin in development and in the container deployment. Routes below are the implemented surface.

## Authentication and response contract

- Sign in with `POST /auth/login` and retain the HTTP-only session cookie. Production uses a Secure, host-only `__Host-agent_session` cookie. Sessions are revocable and each authenticated call checks active organisation membership.
- Send the exact configured `WEB_ORIGIN` as the `Origin` header on mutations. Use JSON bodies where listed. API responses include `X-Request-Id`.
- Success uses `{"data": ...}`, with `meta.nextCursor` on paginated routes. Errors use `{"error":{"code":"...","message":"..."},"requestId":"..."}`. Dates are ISO 8601. Monetary values in sandbox totals use minor units.
- A new request or reply returns `202`. An exact idempotent replay returns `200`. `400` indicates invalid input, `401` unauthenticated, `403` an origin or permission denial, `404` an unavailable resource, `409` a stale revision or incompatible state, `429` rate limiting, and `503` an unavailable dependency.
- Request intake, replies, stakeholder claims and manual follow-ups require a UUID `Idempotency-Key`. Product and patch approvals bind decisions to a revision and digest.

## Identity and requests

| Method and path | Inputs and result | Scope |
| --- | --- | --- |
| GET `/health/live`, `/health/ready` | Process liveness or PostgreSQL and Redis readiness | Public |
| POST `/auth/login` | `{email,password}`, returns identity and sets cookie | Public, rate limited |
| GET `/auth/me` | Current identity, role and organisation | Authenticated |
| POST `/auth/logout` | Revokes the active session | Cookie and origin |
| GET `/users?cursor=` | Read-only member directory, 50 per page | Organisation admin |
| GET `/workspace/overview` | Owned or assigned work, recent activity, unread and role-scoped review counts | Member |
| GET `/requests?cursor=` | Owned or assigned requests, 50 per page | Member |
| POST `/requests` | `{content}`, queues initial work and returns request ID, conversation ID and revision | Member |
| GET `/requests/:id` | Request, conversations, messages, notes, classification revisions, evidence and patch reports | Owner, assignee or same-org patch reviewer for a request with patches |
| POST `/requests/:id/conversations` | `{content,revision}`, creates a new conversation with its first reply | Request owner |
| POST `/conversations/:id/messages` | `{content,revision}`, appends to an existing conversation | Request owner |

## Engineering and product review

| Method and path | Inputs and result | Scope |
| --- | --- | --- |
| GET `/engineering/approvals` | Pending patch candidates | Engineer or admin |
| POST `/requests/:id/patches/:patchId/decision` | `{digest,revision,decision}` with `approve` or `reject`; approval queues an isolated test run | Same-org engineer or admin, independent of requester |
| GET `/requests/:id/tool-history?cursor=` | Tool intents, results, tests and reviews, 30 per page | Same as request detail |
| GET `/product/requests` | Product documents visible to the caller. `?review=pending` filters the reviewer queue | Owner, assignee, invited stakeholder or product reviewer |
| GET `/product/requests/:id` | Claims, conflicts, immutable PRD versions, evidence and tickets | Same as product list |
| POST `/product/requests/:id/stakeholders` | `{email}` invites a current member | Owner or product reviewer |
| POST `/product/requests/:id/claims` | `{topic,section,statement,revision}` records attributed input | Visible product participant or reviewer |
| POST `/product/requests/:id/conflicts/:conflictId/decision` | `{claimId,reason,revision}` records the chosen existing claim | Product manager or admin |
| POST `/product/requests/:id/versions/:versionId/decision` | `{digest,revision,decision,reason}` with `approve` or `reject`. Approval creates local tickets in the same transaction | Product manager or admin |
| GET `/tickets?status=&cursor=` | Tickets from approved versions, status filter and 30 per page | Same as product visibility |

## Delivery, knowledge and audit

| Method and path | Inputs and result | Scope |
| --- | --- | --- |
| GET `/workflow/requests/:id` | Ownership, follow-ups, resolution history and available operations | Owner, assignee, applicable reviewer or admin |
| POST `/workflow/requests/:id/assignment` | `{revision,email}`, with `null` to clear assignment | Owner or admin |
| POST `/workflow/requests/:id/follow-ups` | `{revision,reason,dueAt}` with timezone offset | Owner, assignee or admin |
| POST `/workflow/requests/:id/tickets/:ticketId` | Ticket `{revision,status,blocker,evidence}`. Blocked requires a blocker, done requires evidence | Authorised ticket tracker |
| POST `/workflow/requests/:id/validate` | `{revision}`, prepares a resolution proof from current evidence | Authorised reviewer or owner according to workflow state |
| POST `/workflow/requests/:id/resolve` | `{revision,resolutionId,digest,reason}` confirms a current proof | Request owner |
| POST `/workflow/requests/:id/reopen` | `{revision,reason}` preserves history and opens a new revision | Request owner |
| POST `/workflow/requests/:id/feedback` | `{revision,message}`, records feedback and attaches it to a confirmed resolution when one exists | Owner or assignee |
| GET `/workflow/feedback` | Pending feedback | Product manager or admin |
| POST `/workflow/feedback/:id/review` | `{decision,reason}`, approval publishes reviewed knowledge | Product manager or admin |
| GET `/notifications` | Recipient notifications | Recipient |
| POST `/notifications/:id/read` | Marks a recipient notification read | Recipient |
| GET `/knowledge/documents`, `/knowledge/versions/:id` | Document catalog and pinned source text | Organisation member |
| GET `/knowledge/search?query=&kind=&limit=` | Sources with version, excerpt, offset, score and semantic or lexical mode | Organisation member |
| POST `/knowledge/documents` | `{key,title,kind,content,sourceUrl}` queues indexing, or returns an exact duplicate | Admin |
| POST `/knowledge/versions/:id/reindex` | Requeues an existing index job where eligible | Admin |
| GET `/audit?group=&cursor=` | Organisation workflow metadata, 30 per page. Groups are `workflow`, `tools`, `product`, `failures` and `model` | Admin |

Cursors belong to the caller's current scope and filter. The audit and tool-history projections expose safe fields, including recorded model usage and duration when available. Investigation tool outputs are visible on authorised request detail.

## Private sandbox API

The worker accesses a private loopback service at port 4101. Its read-only routes use the `/api/v1` prefix.

| Path | Query and purpose |
| --- | --- |
| `/health/live`, `/health/ready` | Service and sandbox database status |
| `/collections`, `/payments`, `/logs` | `date=YYYY-MM-DD` for dashboard totals, synthetic rows and calculation logs |
| `/totals`, `/directory`, `/policy`, `/source` | Overall totals, synthetic directory, policy and fixed aggregation source |
| `/calling` | `localTime=HH:mm` returns effective calling restriction |

There is no public HTTP endpoint for arbitrary tool execution, code changes or data queries. The worker registry is the execution boundary. Evaluation runs are available as repository artifacts and through the runner command in the README.
