# Requirements and traceability

## Source and scope

The six-page recruitment PDF defines the assignment outcomes, five mandatory scenarios and final deliverables. The pasted request is the implementation brief. It adds stack preferences, explicit acceptance criteria and a Phase 0 review gate. The PDF permits stack choices and prioritizes a working end-to-end slice within seven calendar days. It also explicitly requires a short demonstration video. The audit below compares the implementation against the original company PDF. The numbered R rows also track the additional implementation brief.

The user's architecture decision requires central stateful orchestration, six functional modules and a shared tool gateway. Build one deployable LangGraph.js workflow for a seeded organisation. Exercise the same orchestration, tool registry and permissions through five assignment scenarios and unseen inputs. The preview is based on synthetic collection records, a small curated knowledge base and four role accounts. Demonstrate how the system reaches a decision and how it reacts when evidence or approvals are missing.

## Requirement traceability matrix

The matrix records implementation status and links to the final audit. The five live scenarios and held-out inputs were executed through the central orchestrator. Hosted pull request and video coverage are tracked explicitly rather than inferred from local artifacts.

| ID | Source | MVP commitment | Acceptance evidence | Status / day |
| --- | --- | --- | --- | --- |
| R01 | PDF §2A and §3, brief §§5–6 | Dynamic questions, structured facts and assumptions, multiple sessions per request | Answer across sessions, restart, and verify the agent retains the answer and avoids repeating it | Verified / 2 |
| R02 | PDF §2B, brief §7 | Five classifications plus pending, append-only revisions and evidence, confidence estimate, unresolved questions and next action | Observe a justified revision and verify that semantic similarity alone cannot trigger duplicate status | Verified / 2–5 |
| R03 | PDF §2C, brief §§8–9, 17 | Compare expected and actual behavior using real synthetic sandbox API results, records, logs, source and policy | Show linked tool outputs and corroborating evidence for a functional root cause | Verified / 3 |
| R04 | PDF §2C, brief §§8–9, 14, 17 | Propose and apply an approved, typed functional correction to a disposable sandbox copy. Run real tests and create a local review artifact | Confirm the baseline fails, the candidate passes regression and protected-policy checks, and the review links to the exact diff and test run | Partial (hosted PR open) / 3 |
| R05 | PDF §2C and §4, brief §§8, 18, 23 | Bounded attempts and escalation with evidence, candidate diffs and actual failure output | Drive a failing candidate through reassessment and recovery or escalation. Verify the baseline is unchanged | Verified / 3, 6 |
| R06 | PDF §2D, brief §10 | Versioned 20-section PRD with alternatives, confirmed inputs, labeled assumptions, explicit unknowns and measurable criteria | Implemented in Phase 4. The product integration suite verifies contextual intake, cited metrics, version history and tickets for approved requirements | Verified / 4 |
| R07 | PDF §2D, brief §§10–11, 14 | Preserve competing requirements with author, timestamps and affected PRD section. Block stale approvals and ticket generation until a valid decision and approval exist | Implemented in Phase 4. The product integration suite verifies conflict blocking, resolution, stale approval rejection and idempotent ticket creation | Verified / 4 |
| R08 | PDF §2E, brief §§12, 14 | Persistent statuses, ticket dependencies, blockers, notifications, follow-ups, validation and reopen | Phase 5 integration reclaims an expired lease, verifies one notification after a replay, rejects stale evidence, and reopens a confirmed resolution without replacing its history | Partial (in-app communication) / 4–5 |
| R09 | PDF §2F, brief §13 | Plain-text and Markdown ingestion, versioned chunks, embeddings, scoped semantic retrieval, reviewed feedback and duplicate candidates | Phase 5 integration ranks current sources with pgvector using fixture embeddings, preserves citations for previous versions, and verifies approved feedback appears with provenance | Partial (manual historical ingestion) / 5 |
| R10 | PDF §3, brief §§4–5, 9, 14–16, 23 | Validated actions, server-side RBAC, isolated tool execution, transactional persistence and approvals bound to artifacts | Test cross-org access, stale approvals, schema errors, concurrent replies and worker interruption | Verified / 1–6 |
| R11 | PDF §3, brief §§19–21, 24 | Role-aware UI backed by REST, structured audit trail, model usage and latency, budget limits | Complete a request through UI and trace its transition, tool duration, decisions and available token counts | Verified / 1–6 |
| R12 | PDF §§3–4, 6, brief §§18, 22 | Deterministic, integration and separate live-provider evaluation for all five scenarios and held-out inputs | Publish JSON results and a human-readable report with commands, actual outcomes, run types, measured latency and explicitly skipped checks | Verified / 6–7 |
| R13 | PDF §5, brief §§27–29 | Docker Compose setup, CI, migrations, synthetic seed/reset, source history, architecture, API, decisions, limitations and demo instructions | Rebuild from a clean checkout and execute setup, seed/reset and test commands. Check the submission's source history and docs | Local verification and CI definition / 1, 7 |
| R14 | PDF §5 | Short demonstration video | Record the running application, show observable outcomes for all five scenarios and provide the recording location | Open / 7 |
| R15 | Brief §§26, 30–31 | Requirements, scope, architecture, workflow, database, API, safety boundaries, roadmap, decisions and directory plan | Review the linked Phase 0 artifacts before scaffolding the app | Complete / 1 |
| R16 | User's mandatory architecture decision | One LangGraph.js orchestrator owns shared context, state, routing, retries and termination. Six functional modules return typed proposals. All tools use one permission and validation gateway. | Verify the modules have no peer, provider or registry dependencies. Deny unauthorized calls from graph, API and job entry points. Resume from stored state after restart, stop repeated decisions, and assert zero chat calls for deterministic paths. | Verified / 2–6 |

## Mandatory scenario checks

| Scenario | Inputs and expected observable outcome |
| --- | --- |
| 1. Ambiguous collection dashboard | Submit the original vague request. Supply a date, timezone, metric and expected count or amount only as requested. Compare a baseline API result to fixture-backed evidence. Inspect logs, selected records and relevant source. Record a failing reproduction, review a proposed correction and verify the approved candidate with the same inputs and a broader suite. |
| 2. Ambiguous productivity request | Submit the proposed AI solution alone. Clarify users, bottleneck and desired outcome across turns. Compare a process change and an AI-assisted option where supported by evidence. Generate a versioned PRD with measurable acceptance criteria, measurement plan and clearly proposed or unknown targets. Approve as a product manager and verify ticket provenance. |
| 3. Calls after 7 PM | Start from the requester’s reported bug. If the agent initially classifies it as a bug, preserve that history. Compare effective configuration, observed behavior, timezone and the approved calling policy. Record an evidence-based operational classification and leave the restriction intact. A deterministic fixture separately tests correction of an intentionally wrong initial classification. |
| 4. Contradictory requirements | Two distinct actors propose incompatible report-access rules. Keep both statements and the previously agreed version. Check that the affected PRD cannot be approved or used to generate tickets during the conflict. Record an authorized decision and a new version. |
| 5. Failed resolution | Run a corrective candidate that fails an independent assertion. Capture exit status and failing assertions, expose them to the next agent step, enforce the attempt limit and escalate when evidence still fails to establish a safe fix. Compare the baseline checksum and confirm the report links to selected evidence, attempts and open questions. |

## Scope and submission gaps to track

- Initial deliverable uses a single organisation in the demo, scoped access throughout, in-app messaging, local tickets and a local review artifact. A hosted pull request is a separate stretch deliverable and a potential gap against PDF §2C. Show the adapter type in the review UI and report whether a real PR was demonstrated.
- Automated corrections cover the synthetic collection calculation module using a small typed edit vocabulary. Other functional problems can be investigated using the available data and escalated with a report. General-purpose code editing and production integrations are outside the MVP.
- Use one live chat and embedding provider through interfaces. Add a second connector only if the five scenario runs are stable. Index text and Markdown initially. Poll for activity and use PostgreSQL for jobs. Phase 1 uses Redis for sign-in rate limiting. Defer BullMQ, push updates, binary-document extraction, external notifications and automatic deployment.
- Implement resolution confirmation, context requests, PRD and patch approvals, conflict decisions and sandbox review. Operational or high-impact configuration changes are handed to authorized operators with a record of the decision.
- Day 7 status should identify unverified criteria separately from failed or deferred criteria. Stop claiming a candidate is ready if any required verification evidence is missing.


## Final company assignment audit

**Verified** refers to an executed check or inspected repository artifact. **Partial** identifies a verified slice with an outstanding assignment clause. **Open** indicates a missing deliverable or a live interview activity the repository cannot certify. Scope is the synthetic application.

| Company PDF requirement | Result | Evidence and remaining gap |
| --- | --- | --- |
| §1 and §2 natural-language problem intake and end-to-end ownership | Verified | Requests create durable conversations and jobs. A request can advance through approval, evidence-based validation and reopen. See R01, R08 and Phase 5 regression results. |
| §2A understand intent, identify gaps, ask contextual questions and challenge assumptions | Verified | Live dashboard and productivity questions, held-out inputs, and contradictory fact checks. |
| §2A remember prior answers, avoid repetition and decide when ready without questionnaires | Verified | Multi-conversation and worker restart tests. The bounded graph rejects repeated questions and proceeds from retained context. |
| §2B bug, new feature, enhancement, configuration or operational, and duplicate | Verified | All classes have typed routes. Live requests demonstrate bug, feature and operational outcomes. Integration cases exercise enhancement and grounded duplicates. |
| §2B explain and revisit a classification | Verified | Classification records include rationale, evidence and revisions. A deliberately incorrect bug assessment was revised after calling-policy inspection. |
| §2C expected versus actual, reproduction, authorised APIs/logs/records/source and root cause | Verified for the synthetic sandbox | Dashboard case captures four payments and 3,800 minor units against two and 2,200. Linked tools provide the evidence for the hypothesis. |
| §2C propose or apply a permitted fix and run tests | Verified for collection totals | Exact independent approval; Docker sandbox candidate; baseline and candidate assertions and diff. Production writes are outside tool capability. |
| §2C create a pull request for human review | Open | Passing candidates have a local review artifact. Hosted pull-request creation and GitHub branch management are absent. |
| §2C bounded recovery, escalation and investigation details | Verified | Live first candidate failed and a second passed. The integration failure case records two real failures, an unchanged baseline and escalation. |
| §2D problem, users, impact, assumptions, existing workflow, dependencies, alternatives and edge cases | Verified | Live productivity PRD and structured product validation. Approved scope is not inferred from model output alone. |
| §2D actionable PRD, measurable criteria, approval, tickets and version history | Verified | Exact approval creates attributable tickets. Conflict cases preserve prior claims, approved versions and tickets. |
| §2E track state, blockers, dependencies and approvals; request missing details | Verified | Ticket transition guards, approval queues, context questions and the durable workflow. |
| §2E follow up with stakeholders and communicate progress | Partial | In-app requester reminders and status history work. Outbound communication and separately targeted stakeholder reminders are absent. |
| §2E validate delivery, reopen failures and maintain an audit history | Verified | Revision-bound proof, human confirmation, reopen and admin audit are exercised by API and browser checks. |
| §2F resolve duplicates and use product documentation, policies, past incidents and PRDs | Partial | Versioned ingestion, source retrieval, related-request search and lexical fallback work. Historical PRD and incident ingestion is operator-driven. |
| §2F rejected AI decisions, feedback, conflicting and stale information | Verified in app scope | Structured validation, repair, reviewed feedback and versioned sources. Prior assertions remain attributable. |
| §3 dynamic context, persistent memory, autonomous tool use, human review and RBAC | Verified | Central stateful LangGraph.js orchestrator, PostgreSQL leases, typed gateway and role/organisation tests. |
| §3 observability, failure recovery, evaluation, latency and cost awareness | Verified | Model duration and available token counts, tool duration, budgets, persistent retry and machine-readable results. No invoice-level cost accounting. |
| §4 scenario 1 ambiguous dashboard | Verified live | Clarification, reproduction and approved candidate passed real tests. |
| §4 scenario 2 ambiguous productivity request | Verified live | Sourced alternatives and metrics, exact approval and three tickets. |
| §4 scenario 3 calling restriction | Verified live and regression | Actual sandbox policy confirms restriction. Separate regression forces and corrects a wrong initial class. |
| §4 scenario 4 conflicting stakeholders | Verified live | Conflicting claims preserved, blocked stale approval, human resolution and revised PRD. |
| §4 scenario 5 failed fix | Verified live and regression | Real first failure and recovery. A separate real-runner test demonstrates bounded escalation. |
| §5 deployable app, source history, architecture, sandbox, evaluator, setup and known limitations | Verified locally | Clean install, service build and disposable deployment checks documented in Phase 8. GitHub-hosted CI execution is tracked separately. |
| §5 short demonstration video | Open | The repository has a five-scene recording script and executed evidence. A recording and submission link are outstanding. |
| §6 explain decisions, evaluate failures and handle unseen or contradictory requests | Verified for executable evidence | Decision log, live held-out requests and automated fault and contradiction checks. |
| §6 live modification of a core workflow | Open interview activity | The architecture and code describe entry points. An interview exercise requires the actual session. |
| §7 seven-day submission window and §8 evaluation intent | Process | Repository reports milestones and explicit gaps. Submission timing and interviewer assessment remain external. |

See the [evaluation report](evaluations/EVALUATION_REPORT.md) for actual commands and results, [limitations](LIMITATIONS.md) for remaining scope, and the [demonstration script](demo/DEMO_SCRIPT.md) for the recording plan.
