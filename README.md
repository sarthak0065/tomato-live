# Tomato Live

A backend engineering competition project for order dispatch and live tracking. The foundation uses Node.js 22, strict TypeScript, Fastify, Zod, PostgreSQL and PostGIS.

## Local setup

Requires Node.js 22.13+ and npm. Docker Compose is recommended for the local database; an existing PostgreSQL 15+ server with PostGIS installed also works.

1. Run `npm ci`.
2. Copy `.env.example` to `.env` and fill in the database connection URL and a unique local PostgreSQL password. Never commit the filled file. The database service defaults to database name `tomato_live` and user `tomato`; use `127.0.0.1:5432` for its host and port. URL-encode the password when constructing a connection URL.
3. Run `docker compose up -d db` and wait until the service is healthy.
4. Run `npm run migrate` to install the schema. The database role must be allowed to create PostGIS, or the extension must already be installed by the database administrator.
5. Run `npm run dev` (default address `http://127.0.0.1:3000`).

For the optional containerized app, fill `CONTAINER_DATABASE_URL` with the same connection details using host `db` and run `docker compose --profile app up --build`. The app runs migrations before starting. Use `npm run build` and `npm start` for a local compiled runtime.

## Configuration

| Variable | Default / requirement |
| --- | --- |
| DATABASE_URL | Required PostgreSQL connection URL |
| HOST | 127.0.0.1; container uses 0.0.0.0 |
| PORT | 3000 |
| NODE_ENV | development |
| LOG_LEVEL | info |
| DB_POOL_MAX | 10 |
| ENABLE_EVAL_ACTORS | false; future evaluator hook |
| POSTGRES_PASSWORD | Required by Compose only |
| CONTAINER_DATABASE_URL | Required for optional Compose app profile |

Configuration errors identify the invalid field without echoing secret values.

## Foundation API

| Method and path | Response |
| --- | --- |
| GET /health | 200, `{"status":"ok"}` (process liveness) |
| GET /ready | 200, `{"status":"ready"}` when DB/PostGIS and migration history are ready; otherwise 503 |
| GET /docs | OpenAPI JSON for registered routes |

Errors use `{"error":{"code":"...","message":"..."}}`. Request logs omit query strings, headers and body by default and redact expected sensitive structured fields.

## Task 2 order API

The paths below match the brief. The request payloads and response codes are provisional application choices because the screenshots do not specify them.

| Method and path | Authenticated contract |
| --- | --- |
| POST /api/orders | Customer; `Idempotency-Key` header (1–128 printable ASCII characters, nonblank); body `{"restaurant_id":"<uuid>","total":12.50}`. Total accepts a number or decimal string with up to 12 integer digits and two decimal places. Returns 201 `{"id":"<uuid>","status":"PLACED","total":12.5}`. Equivalent requests return the stored original 201 result; a different normalized payload for the same actor/key returns 409. |
| GET /api/orders/:id | Owning customer, restaurant, active assigned rider or admin. Returns 200 with `id`, `status`, `total`; an unknown or out-of-scope order returns 404. |
| POST /api/orders/:id/status | Body `{"status":"ACCEPTED"}` (or another legal target). Returns 200 with `id`, `status`, `total`; role restrictions return 403, illegal transitions or unpaid acceptance return 409. |

Legal forward transitions are PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Customer cancellation is allowed in PLACED or ACCEPTED; the owning restaurant or admin can cancel through READY. Only the owning restaurant accepts and readies, and only the active assigned rider picks up and delivers. Terminal orders cannot transition; cancellation does not alter payment facts or imply refunds. READY inserts the initial `dispatch:<order-id>:0` job and status event in the same transaction. Cancellation fences outstanding jobs and releases any active assignment under the rider/order lock protocol. ETA remains null in status events until tracking implementation.

The order routes are registered in the running server and OpenAPI, but without the trusted JWT authentication adapter they return 401. Tests pass explicit principals from test fixtures and verify their roles against the database; no request header or body can substitute for verified authentication. Production payment handling is also pending; only database integration fixtures mark paid orders in tests.

## Verification

- `npm run test:unit` runs the Fastify, configuration and order state-machine tests.
- Create a dedicated integration-test database whose name ends in `_test` (for example, `docker compose exec db createdb -U tomato tomato_live_test`). Set `TEST_DATABASE_URL` in the process environment or an ignored `.env.test.local` file. The integration suite applies migrations; constraint tests roll back transactions and order concurrency tests clean up only their committed, randomly identified fixtures. A missing database fails the suite explicitly.
- `npm run test:integration` runs real PostgreSQL/PostGIS tests.
- `npm test` runs all tests, including the database tests.
- `npm run typecheck`, `npm run lint`, and `npm run build` verify strict compilation and linting.
- GitHub Actions configures an isolated PostGIS service for the same checks.

## Feature status

Foundation and Task 2 order service/routes are implemented. JWT authentication, test logins, rider dispatch worker, SSE tracking, payment webhooks and AI support are pending. Authenticated order contract verification on a deployed server remains deferred until JWT integration. See [progress](docs/PROGRESS.md), [architecture](ARCHITECTURE.md), [specification](docs/SPEC.md) and [AI usage log](docs/AI_USAGE.md).

Local verification on 22 Dec 2026 after Antigravity's independent PASS verdict: 25 tests passed (15 unit and 10 real PostgreSQL/PostGIS integration), type checking, linting, build, dependency audit, compiled migration and HTTP smoke test passed. [Foundation GitHub Actions run 51053051767](https://github.com/sarthak0065/tomato-live/actions/runs/51053051767) passed with a real PostGIS service. Local app container execution remains unverified.

Task 2 independent review: PASS. Antigravity ran all 32 unit tests, type checking and lint; Codex independently reran all 65 tests (32 unit, 33 real PostgreSQL/PostGIS integration including fixture-authenticated HTTP tests), type checking, linting, build, audit and compiled server readiness/OpenAPI/fail-closed smoke checks. All passed, including [Task 2 GitHub Actions run 51059943665](https://github.com/sarthak0065/tomato-live/actions/runs/51059943665) with a real PostGIS service.
