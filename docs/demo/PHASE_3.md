# Phase 3 demonstration

## Reproduce the runs

From the repository root with the local environment configured, start PostgreSQL and Redis, build the isolated test image, and run the integration suite.

```sh
docker compose up -d --build --wait postgres redis
npm run sandbox:runner:build
npm run test:integration -- --disableConsoleIntercept
```

The engineering integration file starts a real sandbox server, loads synthetic records in the sandbox PostgreSQL database, and uses separate requester and engineer identities in the platform test database. Scripted decisions drive the normal LangGraph path to make both cases reproducible. HTTP responses, PostgreSQL rows, application logs, test assertions, exit codes and candidate reports come from actual services and processes. The test output emits the values copied into [the recorded results](phase3-results.json).

## Verified investigation

On 31 March 2026, the dashboard returned four transactions and 3,800 minor currency units. The approved policy and raw rows yielded two posted transfers and 2,200 minor units. The logs confirmed the baseline result, and the source showed that the calculator included pending rows and identified records by row ID. An independent engineer approved the exact proposal. Its isolated rule counted posted transfers by reference. The baseline reproduction failed its assertion. The isolated candidate returned two transactions and 2,200 minor units, passed all five protected assertions, and exited with code 0. The request reached `AWAITING_REVIEW` with a local diff and matching baseline digests.

## Failed-fix recovery

On 1 April 2026, the expected result was two transfers and 4,000 minor units. The first approved candidate kept row-based grouping and returned three transactions and 6,000 minor units. The second approved candidate used equal amounts as identity and returned one transaction and 2,000 minor units. Both Docker runs exited with code 1. The recovery decision cited the first test report. The request escalated after two distinct candidates, retained both outputs, and recorded no verified review artifact. The baseline digest stayed the same.

## Inspect the UI

Run `npm run db:migrate` and `npm run dev` against the local development database. Open the [sandbox dashboard](http://127.0.0.1:4101/) for observed results and the [workspace](http://localhost:5173/) for request submission and engineer approval. With a configured OpenAI credential, the workspace can investigate the seeded dates through the same policy and runner. Approval triggers tests in a disposable container. The local review artifact contains the diff. Restart the worker after configuration changes.
