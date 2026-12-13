# Phase 5 demonstration

Start the database and Redis, build the protected sandbox image for the integration suite, and run the tests.

```sh
docker compose up -d --build --wait postgres redis
npm run sandbox:runner:build
npm run test:integration -- --disableConsoleIntercept
```

1. Ingest a policy with an administrator account and wait for indexing. Search with a paraphrase, inspect the chunk’s source version, and add an updated policy under the same document key. Current search results use the latest indexed version, while the older version remains available at its citation.
2. Use the integration suite to verify PostgreSQL cosine ranking with deterministic fixture vectors. The suite also checks that another organisation’s vectors and source versions are unavailable. The live workspace can use OpenAI embeddings via the opt-in setting in the README.
3. Submit a similar request. The worker gathers scoped knowledge and duplicate candidates through the registry. The duplicate disposition remains in validation until the owner confirms the canonical request.
4. Assign a delivery request, record a blocker, complete prerequisite tickets and add completion evidence. Validate the current tickets. Change their evidence and attempt to confirm the earlier proof. The server returns HTTP 409 until the owner reviews a fresh proof.
5. Schedule a follow-up. The worker retry test captures a transient indexing error, then expires an interrupted lease and resumes it with another worker instance. The delivery test also repeats a reminder job and verifies that only one inbox notification exists.
6. Resolve the request, submit a correction for review, and verify the reviewer’s publication appears with feedback provenance. Reopen the request. The confirmed resolution remains attached to its original revision, and the worker receives a job for the new revision.

The [recorded workflow result](phase5-results.json) comes from the integration test output. The suite uses real PostgreSQL, pgvector, Redis and application routes with deterministic model and embedding fixtures.
