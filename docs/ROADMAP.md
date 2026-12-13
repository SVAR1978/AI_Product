# Seven-day implementation roadmap

Day 1 begins with review of this Phase 0 plan. Schedule by calendar-day offsets from the agreed start date. Verify each phase before moving to the next, and record the actual commands, results and limitations. Keep Git commits scoped to verified milestones and keep credentials out of source history.

| Day | Phases and work | Exit evidence |
| --- | --- | --- |
| 1 | Phase 0 review, then Phase 1. Initialize workspaces, UI/API/sandbox services, Compose PostgreSQL and Redis, migrations and seeds, health, authentication and role checks. | See the [Phase 1 verification report](evaluations/EVALUATION_REPORT.md) for actual results. |
| 2 | Phase 2. Implement the central LangGraph.js graph with shared context, requirement gathering and classification. Wire revisioned state, the sole tool gateway and leased jobs. Add a simple request workspace. | An ambiguous request creates a contextual question, pauses and resumes from stored context after restart. Reject invalid actions and stale commits. Verify deterministic steps skip chat calls and repeated no-progress actions terminate. |
| 3 | Phase 3. Add the bug investigation module, synthetic collection data, reviewed policies, reproducible endpoints and inspection tools. Add the trusted candidate renderer, test runner, versioned engineering approval and local review artifact. | Record a real reproduction, approved sandbox correction and passing protected tests. Capture a separate failing candidate and show the base stays unchanged. Verify runner boundaries before enabling candidate execution. |
| 4 | Phase 4. Add the product management module, structured PRDs, stakeholder requirements, conflict decisions, artifact invalidation, approval and local tickets. | Exercise an ambiguous requirement through approval and ticket creation. Record and resolve a live stakeholder conflict and prove stale approval is rejected. |
| 5 | Phase 5, then Phase 6. Add the knowledge retrieval and follow-up modules, document ingestion, duplicate candidates, reviewed feedback, reminders and reopen. Begin integrating the role-scoped views. | Retrieve a current policy with sources, recover a reminder after restart, confirm and reopen a resolution. Defer external integrations if needed. |
| 6 | Complete Phase 6, then Phase 7. Finish role-aware screens and run deterministic, integration and available live evaluations. Exercise unseen requests, concurrency, invalid model output, stale approvals and failed patches. | Each view uses actual APIs. Record machine-readable results, model usage and failures. Fix blockers from the five scenario runs. |
| 7 | Phase 8. Verify clean-checkout Compose setup and CI configuration. Finish demo script, API reference, limitations and evaluation report. Record a short video of the working app. | Reproducible setup and reset confirmed, results captured with commands and run modes, five scenario outcomes documented, source history and video ready for submission. |

## Evaluation design

- Use deterministic model stubs to test schema gates, role decisions, exact approvals, delayed jobs, conflict invalidation, retries, budget exhaustion and reopening. Stubs supply action proposals only. The tool adapter and sandbox assertions under integration test use real backend behavior.
- Check module dependencies and run gateway contract tests for graph, API and background callers. Assert that deterministic steps complete without chat calls and that retry and termination counters survive worker restart.
- Run five pinned scenario datasets through REST, PostgreSQL, the worker and the synthetic sandbox. Assert evidence IDs, actual test verdicts, candidate hashes, notifications, route permissions and state transitions. Include different phrasing, a plausible near duplicate, missing context, contradictory input, stale approvals and invalid model output.
- Run live-provider cases separately with the same contracts and tools. Save model ID, dataset and code revision, durations, available token counts, assertion results and useful failure links. Put provider outages and missing credentials in skipped or blocked results. Do not infer a pass from a mock.
- Review contextual question usefulness and PRD quality against a short rubric. Use deterministic checks for required sections, measurable criteria, cited facts, unsupported targets and explicit unknowns. Any model reviewer used for qualitative scoring must log rubric and model version. Record sampled human review separately.
- Produce `docs/evaluations/EVALUATION_REPORT.md` and a machine-readable result artifact. Record seed/reset instructions and exact demo steps in `docs/demo/DEMO_SCRIPT.md`. Update `docs/LIMITATIONS.md` with pending or partially verified criteria.

## Technical risks and scope cuts

| Risk | Early signal and response |
| --- | --- |
| Live model weakly follows action contracts or repeats questions | Run one credentialed interaction by Day 2. Start with a compact context and action enum, validate each result and cap repairs. Keep deterministic workflow checks runnable during a provider outage. |
| Candidate isolation or test integrity takes longer than planned | Prove the renderer and protected suite on Day 3. If boundary tests fail, keep proposal and read-only investigation available and document that candidate execution and related acceptance checks are blocked. |
| Background work is duplicated after interruption | Test expired leases and competing workers before adding reminders. Persist intent, fence outcomes and give local effects unique keys. |
| Retrieval misses the correct policy or surfaces stale text | Seed explicit provenance, dates and versions. Test filtered retrieval early. Keep display labels for degraded retrieval and route unresolved decisions to clarification. |
| Concurrent stakeholder updates leave a PRD approval stale | Test the data race with concurrent writes and use a revision lock plus a blocker while material input is awaiting assessment. |
| Time lost to stack or presentation work | Keep one provider and the local adapters. Reserve the last day for clean setup, the report and video. Cut push updates, advanced styling and optional integrations before core scenario checks. |

## Proposed repository structure

```text
/
├── apps/
│   ├── web/                     React workspaces
│   ├── api/                     Express routes and worker entry points
│   └── sandbox/                 Collection service, fixtures and protected tests
├── packages/
│   ├── ai/                      Central graph, functional modules and provider adapters
│   ├── contracts/               Shared DTOs and schemas
│   ├── database/                Prisma schema, migrations and scoped data access
│   └── evaluations/             Fixtures, runners and assertions
├── docs/
│   ├── architecture/            System, workflow and database design
│   ├── api/                     API design and eventual OpenAPI specification
│   ├── decisions/               Architectural decision log
│   ├── demo/                    Demo script and recording reference
│   ├── evaluations/             Evaluation report
│   ├── LIMITATIONS.md
│   ├── REQUIREMENTS.md
│   └── ROADMAP.md
├── scripts/                     Local seed, reset and verification commands
├── .github/workflows/           CI
├── docker-compose.yml
├── .env.example
└── README.md
```

Keep shared schemas in one package. Give the API and worker separate process entry points in the same application package so they can be restarted independently. Keep functional modules beside the graph and keep tool execution behind the server-owned gateway, shared by API and worker callers. Phase 1 creates the web, API, sandbox, contracts and database workspaces. The worker and AI workspaces are scheduled for Phase 2.
