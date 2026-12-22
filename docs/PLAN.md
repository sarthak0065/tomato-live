# Tomato Live implementation plan

Use SPEC.md for external contracts, DECISIONS.md for design choices, ARCHITECTURE.md for transaction and interface details, and TEST_MATRIX.md for acceptance tests.

| Order | Task and checkable outcome | Requirements | Rubric |
| ---: | --- | --- | --- |
| 0 | Resolve remaining contract ambiguities in SPEC.md, record provisional assumptions and document chosen payloads/statuses in OpenAPI. | All open questions | Compatibility across all rows |
| 1 | Establish the deployable Fastify service, strict TypeScript, PostGIS and reviewed data-model migrations (including dispatch, assignment and tracking-event tables), Docker, CI, config validation, OpenAPI, common error format, JWT and role boundaries. Add `README.md` setup, `.env.example`, test logins and initial test workflow. Verify fresh deployment from a clean environment. | M1, O2, SUB5–SUB6 | API/auth 10; Engineering 10 |
| 2 | Implement the order model, idempotent `POST /api/orders`, legal `POST /api/orders/:id/status` transitions, cancellation policy, and `GET /api/orders/:id`. Persist status events and READY jobs in the status-write transaction, enforcing the shared lock order. Test same-key retries, changed payload under same key, concurrent creation, forbidden transitions and role authorization. | API1, API2, API5, M2 | State/idempotency 15 |
| 3 | Implement D7 raw-body HMAC and freshness checks, unique provider event ID and atomic order paid guard, exact amount validation, provisional 409 conflict on replay, payment gate and concurrent duplicate/distinct-event tests. | HOOK3, M6 | Payment 10 |
| 4 | Implement D2 riders row/capacity and PostGIS positions with receipt-order default, optional ordering metadata, nearest lookup, 60-second cutoff and transactional location events for active assignments. Test 100 riders pinging every 5 seconds and metadata/no-metadata behavior. | API3, M3 | Location 10 |
| 5 | Implement D3–D4 due-time jobs, fenced claims, expiry, recovery, partial unique indexes, rider-first locking with actual clock at acceptance and transactional assignment events. Implement D9 flagged actor hook with bounded seeding, fresh near positions, capacity, no admin tokens or extra auth header; add scoped rider offers hook. Test capacity races and worker crashes; run 100 riders/300 orders over 120 seconds with zero double assignments and zero capacity violations. | O1–O2, API4, HOOK1–HOOK2, M4, G1 | Dispatch 20 |
| 6 | Implement D5 authenticated database SSE polling with order-serialized events, consistent initial snapshot/cursor, replay, heartbeats and ETA. Test cross-process writers, snapshot/event races, reconnection and authorization. Verify transactional event production already integrated with order, assignment and location writes in tasks 2–5. | API6, M5 | Realtime/ETA 15 |
| 7 | Implement D8 support JSON contract, scoped read-only tools, deterministic delay classification and live tool-capable provider config. Test unauthorized requests, actual tool calls, provider failures and no invented data; demonstrate a live model call separately from mocks. | API7, M7 | AI support 10 |
| 8 | Complete integration checks and a 200-order/100-moving-rider simulator. Run the deployment in an incognito-like unauthenticated environment where applicable; verify `/docs`, hooks, SSE, webhook signing, README commands, and the live URL. Document actual feature status and AI usage. | G1–G2, SUB4–SUB6 | Engineering 10 and all mandatory live rows |
| 9 | Only if core work is verified: implement and test one or more live bonus features, prioritizing general route rate limiting beyond the seeding hook if selected. Recheck rubric score impact and avoid destabilizing mandatory paths. | B1–B3 | Bonus +30 possible |
| 10 | Prepare the 20-minute walkthrough using actual evidence: double-assignment transaction, late accept/timeout race, location write path and scale, payment signature, AI tool grounding, and deployment. Owner explains and verifies every major change. Review submission links and three-line description before the irreversible submit step. | SUB1–SUB6 | 50% walkthrough |

## Suggested module boundaries

`src/app` (routing/config/auth/errors), `src/orders` (state/payment gate), `src/payments` (webhook), `src/riders` (location/availability), `src/dispatch` (queue/offers/accept), `src/tracking` (SSE/ETA), `src/support` (tools/AI), `src/eval` (flagged hooks), `src/db` (migrations/transactions). These are proposed responsibilities, not required directory names.

## Release gates

1. Unit and database integration tests pass, including concurrent writes and process restart of pending jobs.
2. Docker deployment starts from documented setup, migrations apply, and no secret appears in repo or logs.
3. Mandatory API paths and exact evaluator hook shapes work on the actual live URL; actor hook works with the flag and exact unauthenticated evaluator request shape; other protected operations remain authorized.
4. The owner can explain the critical invariants and observed failure cases. Submit only after the owner approves final links and documentation.
