# Current limitations

- The workspace supports sign-in, sign-out, a personal profile, and the scoped admin directory. Account provisioning uses the local seed. Membership editing, password recovery, SSO and MFA are pending.
- The sandbox provides a separately running service and database readiness. The collection dataset, APIs and investigation tools start in Phase 3.
- PostgreSQL and Redis run under Compose. The web, API and sandbox run as local Node processes. Application containers and CI are scheduled for deployment hardening.
- LangGraph.js orchestration, user request intake, approvals, workflow jobs, retrieval, engineering review, PRDs and mandatory scenario evaluations remain in later phases.
