# Current limitations

- The workspace supports sign-in, sign-out, a personal profile, the scoped admin directory and owner-scoped request intake. Account provisioning uses the local seed. Membership editing, password recovery, SSO and MFA are pending.
- Phase 3 isolates automated edits to the synthetic collection calculation rule. The sandbox service and test harness retain their deliberately defective baseline for repeatable demonstrations.
- PostgreSQL and Redis run under Compose. The web, API and sandbox run as local Node processes. Application containers and CI are scheduled for deployment hardening.
- Verified candidates produce a local review record and await review. Hosted pull requests, engineer assignment, semantic retrieval and follow-ups remain pending.
- Product reviews create local engineering tickets. Same-topic statements with different wording require human review. Cross-topic conflict detection depends on the model's assessment, and every revised PRD still requires explicit approval.
- OpenAI is the configured live adapter. A missing credential is surfaced on the request. Automated tests use scripted decisions and do not measure live model quality.
