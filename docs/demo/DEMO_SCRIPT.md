# Demonstration script

## Set up

1. Follow the [local setup](../../README.md#run-locally). Build the runner and start the worker, API, sandbox and frontend. Use a Gemini key and the evaluated `gemini-3.5-flash-lite` model to generate new live decisions.
2. Open the [request workspace](http://localhost:5173) and [synthetic collections dashboard](http://localhost:4101). Sign in with the seeded requester, engineer, product manager and admin in separate browser profiles. Use `DEMO_PASSWORD` from the local environment. Keep the terminal and any credentials out of view when recording.
3. Optionally run the repeatable live suite in advance. The JSON contains the actual timings, transitions, evidence, approvals and assertion outputs. The evaluator cleans up its temporary organisation, so its requests are available in the report.

   ```sh
   npm run db:test:migrate
   GEMINI_MODEL=gemini-3.5-flash-lite npm run evaluate:live -- /tmp/ai-product-demo.json
   ```

| Role | Demo account |
| --- | --- |
| Requester | `requester@example.test` |
| Independent engineer | `engineer@example.test` |
| Product manager | `product@example.test` |
| Administrator | `admin@example.test` |

## Record the five scenarios

| Scene | Actions and expected evidence |
| --- | --- |
| 1. Ambiguous dashboard | Submit “The collection dashboard is showing incorrect numbers.” Answer the agent with 31 March 2026, Asia/Kolkata, and the observed four payments and 3,800 minor units versus two and 2,200. Show the reproduction, relevant records, logs and source from **Investigation**. Open **Approvals** as an engineer, review and approve the exact candidate. Show the candidate diff, failing baseline assertion, passing candidate assertions and local review. |
| 2. Ambiguous productivity | Submit “We need AI to improve agent productivity.” Describe agents who manually draft after-call notes and a manager-approved target of four minutes per call from an eight-minute baseline. Compare templates and AI drafting, require agent review, and describe the two-week pilot. Show the sourced measures, alternatives and acceptance criteria. Approve the exact PRD as the product manager and show the tickets under that version. |
| 3. Calling after 7 PM | Ask to fix agents being unable to call customers after 7 PM. Supply `19:00` in Asia/Kolkata and the earlier successful `18:59` call when asked. Open **Tool history** and **Investigation**. Show the policy result, operational classification and zero patch proposals. The deterministic wrong-classification test demonstrates the separate bug-to-operational revision. |
| 4. Conflicting requirements | Start a monthly CSV export request. Approve its first PRD. Grant the engineer stakeholder access. Record “Only finance managers may download the monthly CSV” and “All collection agents may download the monthly CSV” under the same topic `report_access` using the requester and engineer accounts. Show both attributed statements, the conflict blocker and approved v1. Resolve the conflict as the product manager and show v2 awaiting a new approval. |
| 5. Failed candidate | Report the 1 April 2026 count of three payments and 6,000 minor units versus two and 4,000. Request that the agent test the amount-based hypothesis first against the protected regression suite. Approve the exact proposal as engineer. Surface the actual exit code, failing assertion and candidate diff. Approve the next exact candidate if proposed. The recorded live run recovered on the second attempt. The deterministic two-failure run separately demonstrates escalation and the unchanged baseline. |

Close with **Audit log** and one source link in **Knowledge base**. Show where to find model usage, tool timings and human decisions. State whether each outcome was observed during the recording or came from a previously executed evaluation. [Recorded evidence](../evaluations/EVALUATION_REPORT.md#phase-7-verification)

## Reset and failure handling

- `npm run sandbox:reset` restores the **local synthetic** payment fixtures and clears sandbox calculation logs. It does not reset platform conversations, approvals or tickets.
- Create fresh request conversations for repeat takes. For a clean platform, use a new disposable Compose project with unused ports and a fresh volume. Keep existing workspace volumes if their records are needed.
- If the model is rate-limited or unavailable, show the actual request state and audit event. A repeat run can take several minutes. Use the captured report to explain the verified behavior and identify it as a previous run.
- To record, capture only the app and terminal output that is safe to share, and include the five scenes and review outcome. The repository contains the script and evaluation evidence. Add the finished video or submission link before handing in.
