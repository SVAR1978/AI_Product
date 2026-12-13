# Agent workflow

One central LangGraph.js `StateGraph` owns context assembly, workflow state, dynamic routing, retries and termination. Each invocation loads the committed request revision, checks whether work can proceed, chooses one next action, validates and executes it, then commits the outcome. A deterministic transition guard checks the preconditions below. Conversation, evidence and prior results shape the next decision through a typed set of available actions. [LangGraph.js graph design](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph)

## Functional modules

Each module is invoked by the orchestrator with a read-only view of shared request context. It contributes typed recommendations, evidence references, artifact drafts or task intents. Calls and results flow through the orchestrator. Modules have no independent loops, private conversation histories, peer calls, provider credentials or tool handles.

| Module | Responsibility and returned proposals |
| --- | --- |
| Requirement gathering | Extract facts, assumptions and answers. Identify conflicting claims and missing information. Propose a contextual question or readiness to classify. |
| Classification | Propose a category or revision, confidence estimate, grounded explanation and unresolved questions. Compare duplicate candidates against request scope and behavior. |
| Bug investigation | Compare expected and observed behavior, propose allowed inspection and reproduction tools, record hypotheses, and interpret candidate test results. Propose review, further investigation or escalation. |
| Product management | Analyze needs and alternatives, draft PRD sections and ticket proposals, and flag stakeholder conflicts or approval needs. |
| Knowledge retrieval | Propose scoped queries and filters, prioritize returned sources and flag stale or conflicting evidence. The gateway executes retrieval through the registry. |
| Follow-ups | Identify blockers, dependencies and reminder eligibility. Propose a durable follow-up job, notification or escalation based on current workflow state. |

## Execution and recovery

Phase 2 activates `GATHERING_CONTEXT`, `CLASSIFYING` and `AWAITING_INFORMATION`. `INVESTIGATING`, `DRAFTING_PRD`, `VALIDATING` and `ESCALATED` are parked states. A revision-checked human update from any of these states queues a fresh intake turn, while prior classifications and messages remain available. Phase 2 escalates at eight steps within a revision. It also caps lifetime steps and model calls across revisions. The lifecycle table below describes the target states and guards.

Phase 3 activates `INVESTIGATING` for the collection sandbox. An evidence-backed proposal enters `AWAITING_PATCH_APPROVAL`. An engineer or administrator other than the request owner approves the exact digest and revision. That decision requeues a deterministic `TESTING` step. Verified reports lead to `AWAITING_REVIEW`. After the first failed candidate, the investigation sees real assertion output and can propose one distinct recovery. A second failure escalates with both reports preserved. Intake changes invalidate pending or approved candidates. The engineering path uses a twelve-step per-turn limit and a two-candidate lifetime budget.

Phase 4 activates `DRAFTING_PRD` for new features and enhancements. The product step sees prior answers, selected stakeholder statements and the last approved version. It can ask a question, save a structured draft or flag a conflict between attributed claims. Questions pause in `AWAITING_INFORMATION` and answers resume the product step. Distinct statements on the same topic create a durable `CONFLICT_DETECTED` state as soon as they are submitted. Different topics also enter a fresh revision for semantic assessment. The previous approval remains visible in history.

Phase 5 schedules one in-app requester reminder per waiting state and revision. A user with workflow access can also schedule a dated reminder. The maintenance worker reclaims expired leases, retries transient failures, and cancels a stale reminder when its revision or expected waiting state changes. Delivery has one durable notification per job.

Current approved product tickets can move through to-do, in-progress, blocked and done. Completing a ticket requires evidence and completed prerequisites. When all current tickets are done, the request enters validation. Product delivery, verified sandbox changes, observed policy restrictions and scoped duplicate links each have deterministic proof rules. A sandbox review requires an independent engineer. The request owner confirms the current proof after a fresh recomputation. Reopening increments the revision, queues renewed work when the state is runnable, and keeps the prior proof and decision history.

The product-manager or admin chooses between the original claims with a recorded reason. Conflicting statements and prior decisions remain stored. The last decision governs the connected group of alternatives. When all conflicts are resolved the worker drafts a new version. Drafts pause in `AWAITING_PRD_APPROVAL`. The exact current revision, digest, stakeholder scope and conflict state are checked under the request lock before a decision. Approval and local ticket creation commit together and move to `TRACKING_DELIVERY`. Rejection records a decision and pauses in `PRODUCT_CHANGES_REQUESTED`. Ticket dependencies refer to requirement keys within the same version.

The implemented graph accepts `ask`, `ready`, `classify`, `gather` and `call_tool`. Persisted context includes original reports, recent messages, attributed notes, asked slots, a compact model-generated summary and prior classification. The worker reserves a model-call budget before dispatch, gives invalid decisions one repair and retries transient job failures up to three attempts. A duplicate claim requires a scoped candidate and evidence from an actual tool result. Both API and worker updates are fenced by the request revision, and worker commits also require the active job lease.

The graph runs a bounded step with conditional routing and a durable boundary between invocations. PostgreSQL is the authoritative store for requests, revisions, counters and pending actions. Graph state is an invocation-local projection of those records. A successful step commits its state and the next job in one transaction. Human waits end the current invocation and persist a waiting state. A reply, approval or relevant system event schedules a new invocation from the saved revision. Recovery reclaims expired leases and reconciles action intents by stable key. This design uses application persistence for resume and avoids a second copy of conversation state in graph checkpoints.

The orchestrator handles waits, lease recovery, approved continuations and eligible reminders deterministically. It reuses versioned summaries, cached retrieval and completed tool results while still applicable. For judgment or generation, it builds one bounded prompt from the current module's input and asks for one structured action per decision. A schema repair counts against the model budget. Repeated state/action pairs without changed evidence or a meaningful result count as no progress. Module selection and guard decisions are recorded against the request revision.

## Lifecycle

```mermaid
flowchart TD
    Open[Open or reopened] --> Gather[Gather context and retrieve evidence]
    Gather --> Classify[Classify or revise]
    Gather --> Info[Await information]
    Info --> Gather
    Classify --> Explore[Investigate behavior and policy]
    Classify --> Product[Draft PRD]
    Classify --> Gather
    Explore --> Classify
    Explore --> Propose[Propose sandbox correction]
    Product --> Conflict[Record conflict]
    Conflict --> Product
    Product --> Approve[Await versioned approval]
    Propose --> Approve
    Approve --> Test[Implement candidate and test]
    Approve --> Track[Create local tickets and track progress]
    Approve --> Validate[Validate an evidence-backed disposition]
    Approve --> Gather
    Test --> Review[Await review]
    Test --> Explore
    Explore --> Escalate[Escalate with report]
    Review --> Validate
    Track --> Validate
    Validate --> Resolve[Resolve and close]
    Validate --> Gather
    Resolve --> Open
    Escalate --> Open
```

The diagram groups related states. The following transition rules are authoritative. Waiting states suspend model execution until an authorized user action or relevant system event. Reminders preserve the waiting state.

| Current state | Allowed next states and prerequisites |
| --- | --- |
| `OPEN`, `REOPENED` | `GATHERING_CONTEXT` after assignment of the current workflow revision |
| `GATHERING_CONTEXT` | `AWAITING_INFORMATION` on one contextual question, `CLASSIFYING` when there is enough evidence for a provisional assessment, or `ESCALATED` on a blocking failure |
| `AWAITING_INFORMATION` | `GATHERING_CONTEXT` on new information, or `ESCALATED` by staff with reason |
| `CLASSIFYING` | `GATHERING_CONTEXT`, `INVESTIGATING`, `DRAFTING_PRD`, or `VALIDATING` for a corroborated duplicate |
| `INVESTIGATING` | `GATHERING_CONTEXT` for missing facts, `CLASSIFYING` for a revision, `PROPOSING_SOLUTION` for a reproduced functional issue, `VALIDATING` for an evidence-backed operational disposition, or `ESCALATED` if blocked or exhausted |
| `DRAFTING_PRD` | `GATHERING_CONTEXT`, `CONFLICT_DETECTED`, or `AWAITING_APPROVAL` after a clean draft |
| `CONFLICT_DETECTED` | `DRAFTING_PRD` after all applicable conflicts have authorized decisions, or `ESCALATED` by staff |
| `PROPOSING_SOLUTION` | `INVESTIGATING` for more evidence, `AWAITING_APPROVAL` when a proposal is eligible, or `ESCALATED` if blocked |
| `AWAITING_APPROVAL` | `IMPLEMENTING` for a current approved patch, `TRACKING_DELIVERY` for an approved PRD, `RESOLVED` for approved verification, `CONFLICT_DETECTED` on a newly identified conflict affecting the PRD, back to the origin stage on rejection or staleness, or `ESCALATED` by staff |
| `IMPLEMENTING`, `TESTING` | `IMPLEMENTING` advances to `TESTING` once the runner records a candidate. `TESTING` advances to `AWAITING_REVIEW` on verified success. Either state can return to `INVESTIGATING` on recoverable failure or move to `ESCALATED` when recovery is exhausted. |
| `AWAITING_REVIEW`, `TRACKING_DELIVERY` | `VALIDATING` after an accepted review or verified ticket delivery and linked acceptance evidence. Rejected reviews return to `INVESTIGATING`. Delivery conflicts return to `CONFLICT_DETECTED` and invalidate affected pending approvals. Blocked work can be escalated with reason. |
| `VALIDATING` | `AWAITING_APPROVAL` for confirmation after evidence checks, `GATHERING_CONTEXT` or the active branch if evidence is missing, or `ESCALATED` if blocked |
| `RESOLVED`, `CLOSED`, `ESCALATED` | `RESOLVED` can move to `CLOSED` after acknowledgment. All three can move to `REOPENED` on authorized input with reason. A reopen advances the work generation and preserves earlier evidence and decisions. |

## Persisted decision context

- Request ID, organisation ID, revision, generation, initiating actor, status, pending decisions, job budget counters and session pointers.
- Recent messages, a bounded readable summary, active facts, assumptions, unresolved question IDs, source references, confirmed answers and contradictory claims. Keep original messages. Summary refresh never replaces source-linked facts.
- Current classification and immutable history with evidence IDs, unresolved questions, a confidence estimate and recommended next step.
- Recent tool executions, outstanding hypotheses and verification state. Include provenance and availability. Missing or partial results are explicit.
- Artifact versions and hashes, approval scopes and effective capabilities. The server derives these from records before each decision.

## Action contract

The provider returns a discriminated object with `type`, typed `input`, a short `rationale` and server-issued `evidenceIds`. Validate structural output, action-specific semantics and current state separately. Persist approved actions and rejected attempts. Treat an invalid model response as a bounded provider failure.

| Action branch | Arguments and guard |
| --- | --- |
| `record_context` | Source-linked fact, assumption, answer or requirement proposals. The server verifies source IDs, attaches actor and timestamps, and keeps prior claims. |
| `ask_question` | Question text, canonical information slot IDs and optional contradiction references. Reject already answered slots absent valid new contradictory evidence. A valid question persists and pauses. |
| `classify` | Category, confidence from 0 to 1, rationale, supporting evidence, unresolved question IDs and proposed next action. Use `PENDING_INVESTIGATION` when justified. `DUPLICATE` requires visible canonical request plus corroborating behavior and scope. |
| `call_tool` | Registry tool ID and its strict input object. Tool policy checks provenance, state, identity, scoped resources and exact approval where needed. |
| `record_hypothesis` | Expected and actual behavior, supporting or refuting evidence and verification observation. Version hypotheses when evidence changes. |
| `draft_prd`, `flag_conflict` | Validated structured PRD sections, or two distinct source IDs, section, explanation and options. Use a transaction to persist material requirement updates, invalidate approvals and apply a conflict blocker. Authorized resolution is a human API action. |
| `record_validation` | Claim, matching evidence and original acceptance criteria. Checked by deterministic verification rules before requesting human confirmation. |
| `escalate` | Reason, impact, linked evidence, attempted corrections, current blockers and a suggested next human action. The workflow may also escalate automatically on a hard limit or unrecoverable failure. |

Initial tunables are eight steps per runnable turn, 60 total steps and 30 model calls per work generation, one repair for an invalid response, up to three job dispatch attempts for transient errors and at most two distinct candidate patches per generation. Persist counters across continuations and worker restarts. Count failed model calls and schema repairs on dispatch. Use one retry owner per operation and count attempts against the relevant budget. A soft turn cap can yield to a bounded continuation only after progress. A wait, terminal disposition, repeated no-progress action, hard budget exhaustion or unrecoverable error ends execution. Escalate when failure or exhausted budgets prevent completion. A new human message can resume a wait. Only an authorized reopen starts a fresh generation. Timeouts, token budgets and returned evidence sizes are configured independently.

## Verification and approval

The PRD payload has 20 required sections. They cover title and version, executive summary, business problem, background, target users, objectives, user stories, functional requirements, non-functional requirements, proposed solution, alternatives, dependencies, constraints, edge cases, risks, acceptance criteria, success metrics, out-of-scope items, unresolved questions and stakeholder approval status. The service derives approval status from decisions. Each measurable metric includes a measurement method and an explicit unknown or sourced baseline and target. Tickets derived from an approved version include title, description, user story, acceptance criteria, dependencies, proposed priority and source section IDs.

When new stakeholder input may affect a PRD, mark the version as needing assessment in the same transaction that records the input. Guard approval and ticket generation against both unassessed input and unresolved conflicts. A conflict record cites the two distinct actors or other authoritative sources, preserves both statements and gives an authorized product manager the proposed options. The authorized decision supplies a reason and leads to a new PRD version. Preserve earlier approval and decision records for audit.

Require an approved patch proposal and a baseline reproduction. A candidate is valid only when the recorded reproduction and full protected suite pass against the same candidate hash, comparator inputs and baseline snapshot. Include the regression result, test output, diff and artifact digests in the review. Manual review can accept a sandbox outcome. It records the environment and has no production effect.

For a policy restriction, validate the observed behavior against the effective policy, configuration and timezone. For a duplicate, record the visible canonical request and the corroborated equivalence. For product delivery, require ticket completion and evidence against the approved PRD's criteria. An approved PRD or delivered ticket by itself leaves the request in the workflow. Require authorized resolution confirmation tied to the current validation artifact, and allow a requester or scoped staff member to reopen with contrary evidence.

Approvals bind to organisation, request, action, artifact version/hash and relevant context revision. Reject self-approval for sandbox execution and review, and require a human product owner for PRD and conflict approval. A new relevant claim, changed base, changed artifact or new conflict supersedes the affected pending or unused approval. Use one durable grant claim per action, permitting idempotent replay of that action after an interruption.
