# Current limitations

## Verified scope

The system supports conversational intake, classification revisions, synthetic collection investigation, independently approved isolated correction tests, versioned PRDs, conflict decisions, local delivery tracking, request reopening, scoped knowledge and audit. All five required scenarios passed in live Gemini runs. The reports retain transient provider failures and distinct deterministic fault tests. [Evaluation report](evaluations/EVALUATION_REPORT.md#phase-7-verification)

## Partial requirements

- Engineering review creates a local artifact with the candidate diff and evidence. A hosted pull request is an unmet assignment requirement. The supported correction vocabulary covers the synthetic collection totals rule. Other issues can be investigated with the available read-only tools and escalated.
- In-app reminders and the request timeline cover requester communication. External notifications, external work tracking and team- or stakeholder-specific delivery channels remain outside the implemented scope.
- Organisation knowledge is versioned and uses reviewed feedback, indexed text and Markdown, and scoped related requests. Existing PRDs and incidents can be ingested as documents. Historical PRDs and incident records are not automatically exported into the knowledge catalog.
- Reviewer and requester sign-off depends on current evidence and grants. Role provisioning is operational, using the demo seed or the create-only administrator command. The app has no self-service provisioning, membership editor, password recovery, SSO or MFA.
- Provider outages and quotas can stop workflows after bounded retries. Same-topic differences create conservative conflict holds. Cross-topic contradictions depend on the model and authorised resolution. Semantic retrieval can fall back to lexical search.
- The deployment is a single-host application stack. The worker has access to the dedicated Docker host through its socket. High availability, automated backups, public TLS infrastructure and hosted observability are deployment responsibilities. The frontend bundle still emits an upstream annotation warning and a bundle-size warning.

## Submission gaps

The short demonstration video is an outstanding assignment deliverable. The [recording script](demo/DEMO_SCRIPT.md) and [audited evidence](REQUIREMENTS.md#final-company-assignment-audit) describe what to show. The repository does not contain a hosted pull-request integration.
