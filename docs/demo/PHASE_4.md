# Phase 4 demonstration

## Reproduce the verified runs

Start the local PostgreSQL and Redis services and build the protected sandbox image for the full integration suite.

```sh
docker compose up -d --build --wait postgres redis
npm run sandbox:runner:build
npm run test:integration -- --disableConsoleIntercept
```

The Phase 4 tests use scripted model decisions through the production LangGraph and exercise real REST routes, role checks, workflow leases and PostgreSQL writes. The [recorded audit result](phase4-results.json) comes from the test output.

1. Submit an ambiguous request for AI to improve monthly reporting. The product step asks who prepares the report and which task takes the most time. The requester reports a 20-minute baseline. The PRD cites it and leaves the target unknown.
2. Record “Only managers may download the monthly customer report.” Review PRD version 1 and approve it with the product-manager role. Concurrent submission of the same approval produces just one ticket. Both results return the same ticket count.
3. Invite a second stakeholder and record “All agents may download the monthly customer report” under the same topic. The server creates a conflict immediately and returns HTTP 409 on an attempted approval. Both authored claims are visible. Version 1, its approval, and its ticket compare equal to their saved historical state.
4. A product manager explicitly selects the second statement and records a reason. Version 2 contains the new requirement and starts with zero tickets. Approving version 2 creates its ticket. Version 1 remains approved in history with the original managers-only decision.
5. A second test uses different topic identifiers for conflicting statements. The new input blocks the old draft immediately. The model flags the semantic conflict using the claim IDs. A third test verifies that unsupported numeric claims trigger a repair and a rejected draft produces zero tickets.

## Use the workspace

Run `npm run db:migrate` and `npm run dev`. Sign in as `requester@example.test` and submit a feature request. Open **Product** after classification. Use **Grant product access** to invite a local member and submit attributed statements under a shared topic. Sign in as `product@example.test` to inspect the claims, resolve conflicts, and approve an exact PRD version. Previously approved versions and tickets remain visible on the same product page.
