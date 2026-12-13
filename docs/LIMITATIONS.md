# Current limitations

- The workspace supports sign-in, sign-out, a personal profile, the scoped admin directory and owner-scoped request intake. Account provisioning uses the local seed. Membership editing, password recovery, SSO and MFA are pending.
- The sandbox provides a separately running service and database readiness. The collection dataset, APIs and investigation tools start in Phase 3.
- PostgreSQL and Redis run under Compose. The web, API and sandbox run as local Node processes. Application containers and CI are scheduled for deployment hardening.
- Phase 2 implements intake and classification. Engineering, product and validation states stop at handoff. Approvals, engineer assignment, investigation tools, PRDs, semantic retrieval and follow-ups remain in later phases.
- OpenAI is the configured live adapter. A missing credential is surfaced on the request. Automated tests use scripted decisions and do not measure live model quality.
