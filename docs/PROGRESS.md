# Progress

Updated 22 Dec 2026.

## Current task

Task 3 — signed payment webhook and atomic payment protection (M6, HOOK3, D7). Implemented and locally verified on integrated `main`. Owner supplied independent Antigravity PASS (0 Critical, 0 High, 0 Medium, 0 Low) and authorized publication. Post-review verification passed.

## Completed

- Extracted screenshot requirements, evaluator hooks, rubric and submission checklist.
- Created the eight-document harness.
- Evaluated all ten supplied review findings against the screenshot requirements and existing documents. Recorded dispositions in DECISIONS.md, refined the architecture, and expanded the plan and test matrix.
- Established `codex/foundation` with strict TypeScript/Fastify, Zod configuration, structured redacted logs, common errors, health/readiness, and OpenAPI JSON at `/docs`.
- Added PostgreSQL/PostGIS pool, transactional checksum-verified migrations, role/foreign-key/check constraints, spatial and dispatch indexes, payment uniqueness and tracking-event schema.
- Added Dockerfile, Compose, CI, environment example, README, and Vitest unit/real database tests.
- Red/green verification: configuration/HTTP tests failed before implementation; integration suite failed before migration implementation; sensitive-body/token redaction regression failed before its fix.
- Final local verification on Node 22.24.0: 25/25 tests (15 unit, 10 real PostgreSQL/PostGIS integration), strict type checking, lint, build, and dependency audit passed. Compiled migration CLI and HTTP health/readiness/OpenAPI smoke test passed. Compose and CI YAML parsed; PostGIS image tag exists.
- Antigravity independently reviewed foundation source, migration, tests and configuration and reported PASS with 15/15 unit tests, type checking and linting passing. Codex reran unit and real database integration tests independently (25/25 combined), type checking, lint, build, audit, compiled migration and HTTP smoke test after receiving the verdict. All passed; no regression fix was warranted.
- Published foundation commit `41d8cdf` to `origin/codex/foundation` and verified the matching remote commit. [GitHub Actions run 51053051767](https://github.com/sarthak0065/tomato-live/actions/runs/51053051767) succeeded, including PostGIS container setup, dependency installation, linting, type checking, build and the full test suite.
- Fast-forwarded foundation into `main` at `e699211`; [main CI run 51055798668](https://github.com/sarthak0065/tomato-live/actions/runs/51055798668) passed.
- Implemented Task 2 (M2, API1, API2, API5): legal state/role policy, DB-backed actor-scoped creation idempotency, immutable duplicate response, atomic order/status events and first READY job, cancellation cleanup and assignment release. Added order routes with a trusted authentication resolver interface and fail-closed default. Payment and identities used only in test fixtures.
- Red/green verification: state policy (17 tests), creation/idempotency/read (9), transition/concurrency/rollback (10), HTTP contracts (4), and invalid control-character key regression observed failing before fixes. Final 65/65 tests (32 unit, 33 real DB integration), type checking, lint, build and audit passed; compiled server readiness, OpenAPI and unauthenticated 401 smoke checks passed. Existing foundation migration and tests preserved.
- Antigravity reported 32/32 unit tests, type checking and lint passing, and inspected the order integration tests without executing them because its environment lacked TEST_DATABASE_URL. Codex independently reran all 65 tests (including 33 real database tests), type checking, lint, build, audit and the compiled fail-closed smoke check after the verdict. All passed; no regression fix was warranted.
- Published Task 2 commit `8398002` on `origin/codex/task-2-orders`; remote HEAD was verified. [GitHub Actions run 51059943665](https://github.com/sarthak0065/tomato-live/actions/runs/51059943665) passed all steps, including real PostGIS service initialization and the full suite.
- Integrated Task 2 into `main` at `b45a9c9`; [main CI run 51060584029](https://github.com/sarthak0065/tomato-live/actions/runs/51060584029) passed.
- M1/HOOK1: JWT HS256 issuer/audience and expiry checks, configured secret, persisted actor lookup, existing resource/role enforcement, operator-only issuance for stored actor IDs, Bearer challenge and OpenAPI documentation. Actor hook uses the flag, strict bounds and roles, real rider/capacity/near-position persistence in one transaction, shared database rate limit and secret-free logs.
- Red/green verification: JWT/config tests and evaluator/auth HTTP integration tests failed before implementation; 401 Bearer challenge regression failed before fix. Final 83/83 (41 unit, 42 real DB integration), type checking, lint, build and audit passed. Compiled smoke verified required secret, default disabled evaluator hook, enabled seeding, customer JWT access, cross-customer 404, operator-issued admin JWT and OpenAPI security. No prior migration or test removed.
- After the owner supplied Antigravity's PASS verdict, Codex reran the full 83-test suite, type checking, lint, build and dependency audit. All passed; no blocking findings or regression fixes were reported.
- Published M1/HOOK1 commit `0d03ece` and verified remote branch HEAD. [GitHub Actions run 51063916452](https://github.com/sarthak0065/tomato-live/actions/runs/51063916452) passed all steps, including real PostGIS service initialization and the full test suite.
- Task 3: scoped raw JSON parser, constant-time HMAC-SHA256 verification, inclusive ±300-second freshness, raw-token exact amount validation and PostgreSQL numeric comparison, configured provider secret, atomic payment event/paid marker using the order lock and existing unique constraints. Existing status transitions, migrations and auth boundaries preserved. Provisional response and eligibility choices documented in D7, README and OpenAPI.
- TDD: 21 new real-DB HTTP tests first failed because the webhook route was absent. The initial sandboxed run could not connect to loopback PostgreSQL; the authorized real-DB run observed the expected failures. Corrected decimal normalization after the first implementation run, then passed all 21. Expanded tests to 23 integration and 4 configuration unit cases, including demonstrable PostgreSQL lock contention, a global event ID race, and rejection of an absent signature. Full local verification: 110/110 tests (45 unit, 65 real PostgreSQL/PostGIS integration), type checking, lint and build passed. Independent review, CI and live evaluator webhook verification pending.
- Antigravity independently reviewed Task 3 and reported PASS with zero findings at every severity. Its 45 unit tests, type checking, lint and build passed; database integration tests were inspected but not independently executed because `TEST_DATABASE_URL` was unavailable. Codex reran all 110 tests (45 unit and 65 real PostgreSQL/PostGIS integration), type checking, lint and build after the verdict; all passed. No blocking findings required changes. CI results for the published implementation are tracked in GitHub Actions.

## Open issues

- Unspecified evaluator response codes and payloads, cancellation rules, radius, ETA and tool names are tracked in SPEC.md. The reviewed design supplies provisional choices where possible.
- Hosting and actual live LLM configuration are pending.
- Docker is unavailable locally, so the local app container build and Compose execution remain unverified. Local real database tests ran against an isolated PostgreSQL 15.20/PostGIS 3.3 WSL cluster; remote CI verified its PostGIS service and full test suite.
- Deployed evaluator/authenticated order and payment contract verification, rider location pings and dispatch worker, tracking and AI routes remain pending. D7 records provisional payment contract choices; D11 records provisional order contracts/cancellation rules. D12 records local JWT issuer/operator issuance assumptions; no public login was specified.

## Next action

Task 3 independent review and post-review verification passed; the owner authorized commit and push to `main`. Verify remote HEAD and CI on the published commit. Next planned implementation is Task 4 — rider locations (M3, API3, D2), when the owner authorizes it.
