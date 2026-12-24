# Tomato Live

A full-stack engineering competition project for food delivery dispatch, real-time tracking and grounded AI support with a responsive React dashboard. The foundation uses Node.js 22, strict TypeScript, Fastify, Zod, PostgreSQL and PostGIS.


## Current release status - 24 December 2026

- Live API: https://tomato-live-production-4fdab5ba.up.railway.app
- OpenAPI: https://tomato-live-production-4fdab5ba.up.railway.app/docs
- Readiness: https://tomato-live-production-4fdab5ba.up.railway.app/ready
- Repository: https://github.com/sarthak0065/tomato-live
- Deployment: Railway, Node.js 22, persistent PostgreSQL 15/PostGIS 3.5.
- Verified application commit: `e686d43` (D14 pending-slot correction).
- D14 initial [GitHub Actions CI and Docker smoke](https://github.com/sarthak0065/tomato-live/actions/runs/51633235672) and [corrected release CI and Docker smoke](https://github.com/sarthak0065/tomato-live/actions/runs/51635619542) passed.
- Local full regression: 260/260 passed, including the new dispatch selection tests.
- Type checking, lint, build and Git diff checks passed.
- Live AI support: OpenRouter with NVIDIA Nemotron, both support questions verified through the simulator.
- Test credentials: generated through the documented evaluator actor endpoint. Secrets are supplied through environment configuration.

### Live verification

| Check | Observed result |
| --- | --- |
| Public HTTPS and readiness | Passed |
| Live AI and tracking smoke test | 2/2 orders delivered; AI and tracking verified |
| G2-shaped simulator | 200/200 delivered, 100 riders, 6901 pings |
| G2 elapsed / assignment p95 | 350.065 s / 12.368 s |
| M4-shaped simulator retry | 300/300 delivered, 100 riders, 10801 pings |
| M4 elapsed / assignment p95 | 543.884 s / 13.982 s |
| Duplicate assignment and capacity violations | Zero observed in completed simulator runs |
| Sampled live tracking | Verified |
| Database restart persistence | Order count remained 744 |
| Missing and invalid JWT | Both rejected with HTTP 401 |
| Unsigned payment webhook | Rejected with HTTP 400 |
| Unauthenticated AI support | Rejected with HTTP 401 |

### Latest release verification

- Local dispatch: 300/300 assignments in 120 seconds; p95 836.1 ms.
- Local tracking: 100 concurrent streams; 1000/1000 ordered events; p95 551.0 ms.
- Final live D14 benchmark: 100 riders, 300/300 accepted within 114.493 seconds, 300/300 delivered within 115.540 seconds of workload start, with 2,317 pings and zero observed duplicate assignments or capacity violations.
- READY submission window 111.136 s (110 s scheduled pacing); READY-to-accept p95 6.517 s, maximum 8.604 s; full elapsed including initialization 125.516 s. Live AI and sampled SSE verified. Production worker concurrency remains 1.
- Final live B1/B2/B3 probes passed: two compatible orders assigned to one rider, three surge orders distributed across two one-slot riders, and 40 invalid requests returned 36 HTTP 401 and four HTTP 429 while a legitimate order read returned 200.
- Dashboard visual checks: desktop 6/6 and mobile 8/8, owner-confirmed.
- Latest published UI commit: a3fa6ae; CI and deployment verification pending.

### Known limitations

- Both the local integration workload and final public HTTP run assigned 300/300 orders within the 120-second workload window. Full external run duration includes initialization and exceeds 120 seconds; official evaluator performance remains unverified.
- An earlier live 300-order attempt failed with a fetch error. The retry completed; the original failure's root cause remains unconfirmed.
- Live READY-to-accept latency includes network and simulator scheduling overhead.
- Sustained capacity of 50,000 orders per day has not been established.
- Delivery-leg ETA is implemented for orders with a stored destination; legacy orders without one return unavailable ETA after pickup.
- B3 rate limiting is implemented and deployed; official live bonus scoring remains unverified.
- Route pairing and surge-aware assignment are implemented under D14. Geographic pairing uses a shared restaurant and destinations within 300 m, with a 250 m nearest-rider preference envelope.
- Hosting continuity through 31 January is owner-confirmed, not independently guaranteed.
- Official evaluator results and the owner walkthrough remain pending.

### AI-assisted development

Codex assisted implementation and testing. Antigravity provided independent reviews where available. ChatGPT assisted provider debugging, manual deployment, live verification and documentation preparation. The owner executed the guided manual operations. See [AI usage log](docs/AI_USAGE.md).

The following sections retain the historical engineering record. Earlier pending statuses describe the state at the time of those checks; this current release section supersedes them.

## Local setup

Requires Node.js 22.13+ and npm. Docker Compose is recommended for the local database; an existing PostgreSQL 15+ server with PostGIS installed also works.

Native Windows PostgreSQL 15.20 with PostGIS 3.5.3 is verified for local development and all integration tests. WSL is no longer required. If using a native database, start that instance in step 3 instead of Compose, and configure your private connection URLs for its local port.

1. Run `npm ci`.
2. Copy `.env.example` to `.env` and fill in the database connection URL, a unique local PostgreSQL password, `JWT_SECRET`, and `PAYMENT_WEBHOOK_SECRET` (the provider's shared secret). Generate unique local test secrets with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Never commit the filled file or the secrets. The database service defaults to database name `tomato_live` and user `tomato`; use `127.0.0.1:5432` for its host and port. URL-encode the password when constructing a connection URL.
3. Run `docker compose up -d db` and wait until the service is healthy.
4. Run `npm run migrate` to install the schema. The database role must be allowed to create PostGIS, or the extension must already be installed by the database administrator.
5. Run `npm run dev` (default address `http://127.0.0.1:3000`).

For the optional containerized app, fill `CONTAINER_DATABASE_URL` with the same connection details using host `db` and run `docker compose --profile app up --build`. The app runs migrations before starting. Use `npm run build` and `npm start` for a local compiled runtime.

## Frontend dashboard

The responsive React, TypeScript, Tailwind CSS and Leaflet dashboard includes Overview, Orders, Tracking and AI Support.

For development, run `npm run dev` and `npm run frontend:dev` in separate terminals. Open http://localhost:5173. API requests are proxied to port 3000.

For production, run `npm run build`, apply migrations and run `npm start`. The dashboard and API share the same origin.

Initialize a demo session to generate test actors. Payments require a signed webhook or the authorized simulator. Payment secrets are never embedded in the frontend.

## Configuration

| Variable | Default / requirement |
| --- | --- |
| DATABASE_URL | Required PostgreSQL connection URL |
| HOST | 127.0.0.1; container uses 0.0.0.0 |
| PORT | 3000 |
| NODE_ENV | development |
| LOG_LEVEL | info |
| DB_POOL_MAX | 10 |
| JWT_SECRET | Required for API startup and operator token issuance, at least 32 characters. Migration CLI only requires database configuration. |
| JWT_TTL_SECONDS | 3600; allowed range 60–86400 |
| PAYMENT_WEBHOOK_SECRET | Required for API startup; nonblank provider shared secret. Supply the evaluator's specified value through deployment configuration. |
| ENABLE_EVAL_ACTORS | false; explicitly set true to enable evaluator actor seeding |
| DISPATCH_RADIUS_METERS | 5000; configurable positive integer radius (provisional D4) |
| API_RATE_LIMIT_ACTOR_PER_MINUTE | 1200; total authenticated requests per verified actor |
| API_RATE_LIMIT_AUTH_FAILURE_PER_MINUTE | 120; failed authentication attempts per direct source IP |
| API_RATE_LIMIT_WEBHOOK_PER_MINUTE | 1200; verified webhook attempts per direct source IP |
| API_RATE_LIMIT_WEBHOOK_INVALID_PER_MINUTE | 120; invalid webhook verification/decoding attempts per direct source IP |
| LLM_BASE_URL, LLM_MODEL, LLM_API_KEY | Optional for server startup; all required for AI support. OpenAI-compatible Chat Completions base URL, tool-capable model, provider secret. |
| LLM_TIMEOUT_MS | 10000; total provider deadline, 1000–30000 |
| LLM_MAX_CONCURRENT | 4; per-process active support requests, 1–32 |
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

Legal forward transitions are PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Customer cancellation is allowed in PLACED or ACCEPTED; the owning restaurant or admin can cancel through READY. Only the owning restaurant accepts and readies, and only the active assigned rider picks up and delivers. Terminal orders cannot transition; cancellation does not alter payment facts or imply refunds. READY inserts the initial `dispatch:<order-id>:0` job and status event in the same transaction. Cancellation fences outstanding jobs and releases any active assignment under the rider/order lock protocol. Tracking events include ETA when supported by persisted facts.

Send `Authorization: Bearer <jwt>` to the order routes. The server verifies HS256 signatures, issuer, audience and expiry, and checks the persisted actor role before resource authorization. Missing, invalid or expired credentials return 401 with a Bearer challenge. A successful signed payment is required before the owning restaurant can change an order to `ACCEPTED`.

## Authentication and evaluator actor creation

`POST /api/eval/actors` is available only with `ENABLE_EVAL_ACTORS=true`. The default is disabled (404). It does not require an extra authentication header, as specified by the evaluator.

Example request: `{"riders":2,"restaurants":1,"customers":1,"near":{"lat":28.6,"lng":77.2},"rider_capacity":2}`.

The response has exactly `riders` (objects with `id`, `token`, `capacity`), `restaurants` and `customers` (objects with `id`, `token`). Use the returned scoped tokens as Bearer credentials for the corresponding actors. The hook validates integer counts 0–500 per role, total 1–1000, coordinate bounds, and capacity 1–100. It atomically persists actors, rider capacities and fresh initial PostGIS positions at the supplied coordinates. A database-backed fixed-window limit allows 60 requests per minute per connection source IP across API processes. The hook rejects extra fields, including any admin or role override. It returns 429 when limited and `Cache-Control: no-store` on enabled requests. Forwarded IP headers are not trusted by default. Enable the hook only for the intended evaluation/test environment.

For a trusted operator to obtain a test admin token, provision an admin actor using privileged database access (`INSERT INTO actors(role) VALUES ('admin') RETURNING id;`), then run `npm run auth:token -- <actor-id>` with local secret/database configuration. The command reads the actor's persisted role and prints its short-lived token. Treat the token as a credential. It supports existing actors of all four roles and is not exposed as an HTTP endpoint. A public login/enrollment mechanism is unspecified by the evaluator; this operator command and the flagged test hook provide controlled token issuance.

## Task 3 payment webhook

`POST /api/payments/webhook` accepts `application/json` and the evaluator body `{"id":"<provider-event-id>","type":"payment.succeeded","data":{"order_id":"<uuid>","amount":12.50}}`. Send `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Sign the exact transmitted bytes. The timestamp window is inclusive ±300 seconds (D7). The HMAC authenticates the provider; a JWT is unnecessary.

Provisional response contract (the brief does not specify response codes or body): 200 `{"status":"ok"}` for a first valid payment, 400 for malformed/forged/stale requests or incorrect amounts, 404 for an unknown order, 409 for valid replay, an already-paid order or an ineligible order, and 500 for an unexpected transaction failure. Amounts accept plain nonnegative decimal numbers or strings within the existing order money range and scale. The raw numeric token is preserved before any floating-point conversion can round it. Only an unpaid `PLACED` order can be paid; payment records the event and paid marker atomically and leaves acceptance to the restaurant. Cancellation preserves existing paid facts; refunds are outside the documented contract.

## Task 4 rider locations

`POST /api/riders/:id/location` uses the authenticated rider's Bearer token and accepts `{"lat":28.6139,"lng":77.209}`. The brief specifies the endpoint and 60-second offline rule; the payload and responses below are provisional (D2). Coordinates must be finite JSON numbers, latitude −90–90 and longitude −180–180 inclusive. Optional `sequence` is a nonnegative safe integer and `timestamp` is a timezone-qualified ISO timestamp with at most six fractional digits. Either or both can be omitted.

A valid ping returns 200 `{"status":"ok"}`; stale/equal supplied ordering metadata returns 200 `{"status":"ignored"}` without updating position, last-seen or tracking events. Each supplied metadata field must advance its own prior accepted value. Metadata-free pings follow rider-lock serialized receipt order and preserve prior ordering baselines. Client time does not set freshness. Missing or invalid authentication returns 401, disallowed roles 403, non-owned or missing rider records 404 and invalid payloads 400.

The current point is `geography(Point,4326)` in longitude/latitude order. The database clock timestamps accepted pings under the rider lock. The internal nearest-rider query uses `ST_DWithin`, exact distance in meters, a 60-second strict freshness cutoff, assignment-derived free capacity and stable rider-ID ordering. Task 5 rechecks advisory candidates under locks. Each accepted ping updates active orders' tracking sequences and appends location events in the same transaction, which Task 6 delivers via SSE.

## Optional delivery destination

POST /api/orders accepts an optional delivery_location object, for example {"lat":28.625,"lng":77.219}. Migration 005 persists this destination as a PostGIS geography point. The destination participates in idempotency comparison when supplied. Existing requests without a destination remain supported.

## Task 5 durable dispatch

The server starts an asynchronous worker polling persisted due jobs with `SKIP LOCKED`, fenced 30-second claims and 1–30 second exponential retry. READY atomically enqueues work. Offers expire after 30 seconds of database time and schedule the next rider; exhausted rounds retry with a new persisted round. Multiple workers can run against the same database. DISPATCH_WORKER_CONCURRENCY supports 1-8 concurrent worker loops per process and defaults to 1. On shutdown the worker finishes its in-flight operation; expired leases are reclaimable after restart.

Dispatch chooses nearby fresh riders with free capacity by spheroidal distance and rider ID; a candidate is rechecked after its rider and order locks and the job fence. The evaluator `near` coordinate seeds each restaurant's pickup geography with the existing HOOK1 request. For a restaurant created by the operator, set `actors.pickup_position` to a WGS84 geography point; an unlocated restaurant's READY orders keep retrying. The initial radius is 5000 m, configurable; the competition does not specify origin or radius. The migration adds nullable pickup position and dispatch-round fields without altering the published order/actor API.

Authenticated riders use `GET /api/riders/:id/offers` (exact response `{"offers":[{"offer_id":"<uuid>","order_id":"<uuid>"}]}`), then `POST /api/riders/:id/offers/:offerId/accept`. Only pending unexpired offers appear. A successful or repeated accepted offer returns provisional 200 `{"status":"ok"}`; expired or unavailable offers return 409, wrong role 403, non-owned/missing resources 404 and unauthorized 401. Acceptance locks rider then order and offer, checks actual expiry and capacity, inserts the assignment and its tracking event atomically, and closes outstanding jobs. An offer does not reserve capacity. Failed attempts keep the order eligible for further dispatch; successful assignment leaves it READY for the existing pickup transition.

## Task 6 real-time tracking and ETA

`GET /api/orders/:id/track` uses `Authorization: Bearer <jwt>` and streams `text/event-stream`. Authenticated customers can track their own order, with the same read scope as `GET /api/orders/:id` for the owning restaurant, active assigned rider and admin. Unknown/inaccessible orders return 404 before streaming and missing/invalid authentication returns 401. The scope and token are checked on every poll; revoked access closes the stream.

The provisional D5 event types are `snapshot`, `status`, `assignment` and `location`. Each event has a per-order decimal `id` and JSON data with `order_id`, `status`, `rider_id`, `location` (`{lat,lng}` or null), and `eta_seconds` (integer or null). Initial connections receive a consistent snapshot and watermark; reconnect with `Last-Event-ID` to replay committed events strictly after that ID. Invalid, future or older-than-retained IDs receive a fresh snapshot. Events are retained for the evaluation window and polled in pages of 100 every 500 ms. Clients deduplicate by ID after reconnect. A client can use an HTTP streaming client that sends Bearer headers; the native browser EventSource API lacks custom authorization headers.

Responses disable proxy buffering and caching, and send `: heartbeat` comments every 15 seconds while idle. Slow consumers wait for writable drain for up to five seconds, after which their connection closes. Disconnection and shutdown cancel polling, and no PostgreSQL connection is retained between pages. Historic events retain the ETA recorded in their transaction; new snapshots calculate it from current data. ETA uses straight-line PostGIS distance at an assumed 25 km/h. READY orders target the restaurant; PICKED_UP orders target the stored delivery destination. DELIVERED gives zero. Cancelled, unassigned, stale or missing-location/target cases give null. This is not a traffic-aware estimate.

## Task 7 grounded AI support

`POST /api/support/ask` uses Bearer authentication with the existing order-read scope. The provisional D8 request is `{"order_id":"<uuid>","question":"Where is my order?"}`. `question` must contain nonblank text up to 1000 characters, with no unexpected fields. Success returns `{"order_id":"<uuid>","answer":"<grounded text>","status":"<order status>","delay_reason":"<reason code>","eta_seconds":null}` (ETA is an integer when available). Missing or invalid credentials return 401; unknown or inaccessible orders return 404 before a provider call. Invalid requests return 400, oversized bodies 413.

Configure `LLM_BASE_URL` (HTTPS OpenAI-compatible API base such as `/v1`, or loopback HTTP for local testing), `LLM_MODEL` (a Chat Completions model supporting function tools and `max_completion_tokens`), and `LLM_API_KEY` in the environment. These settings refer to the provider operator config; the three values must be valid for AI support to succeed. Provider redirects are refused. No credentials are committed or returned to the model. The provider must call `get_order_context(order_id)` and `get_delay_reason(order_id)` exactly once before choosing a bounded answer focus. The server validates each tool request against the authenticated order and renders the answer from one persisted snapshot. The model has no mutation/SQL capability or authority to return arbitrary prose. [Function-calling protocol](https://developers.openai.com/api/docs/guides/function-calling?api-mode=chat).

Reason precedence is `NONE` for terminal orders, `AWAITING_PAYMENT` for unpaid orders, `RESTAURANT_PENDING` for PLACED/ACCEPTED, `AWAITING_RIDER` for READY without active assignment, `RIDER_OFFLINE` for an assigned rider with a last-seen timestamp at least 60 seconds old, otherwise `UNKNOWN`. These describe observable conditions; an actual missed deadline cannot be inferred without a promised delivery time. ETA reuses D5 and is null for the delivery leg without a stored destination.

If provider configuration is missing or invalid, the request times out, capacity is saturated or the provider fails/rate-limits, the endpoint returns a clear 503. Invalid provider output, unsupported/cross-order tool requests or missing required tool calls return 502. No simulated AI success or arbitrary provider text is returned. A per-process cap of four active requests and ten-second deadline apply by default, with at most three model turns, two unique tool calls, 1024 completion tokens per turn and a 64 KiB response limit. Logs omit request prompts, tool payloads and credentials.

## Task 9 bonus — API rate limiting

General API quotas (B3) are enforced by PostgreSQL-backed atomic minute buckets shared across API processes. A customer, restaurant, rider or admin has one quota across authenticated routes, independent of their IP or token representation. Failed authentications and webhook signature/decoding failures each have a separate per-source quota. After signature and schema validation, a distinct eligible payment charges the verified webhook quota in the same transaction as its payment event and paid marker. Replays return 409 without charging that quota; exhausted admission returns 429 and rolls back the payment. HOOK1 retains its original 60/minute limit. The server explicitly uses `trustProxy: false` and the connection IP; configure a reviewed trusted proxy allowlist only when deploying behind a known proxy. OpenAPI, health and readiness are unmetered. SSE counts once when opened or reconnected; subsequent authorization checks continue throughout the stream.

Exceeded quotas return HTTP 429 with `{"error":{"code":"RATE_LIMITED","message":"API request limit exceeded"}}` and `Retry-After: 60`. All limit settings accept positive integers up to 1,000,000 per minute. Migrations 003 and 004 are required before starting the updated application. Maintenance deletes expired buckets in limited, non-blocking batches on the background worker lifecycle. The JWT verifier caches recent exact permanent failures by hashed token fingerprint (1,024 entries, 60-second expiry); unique invalid tokens still require verification. No raw token or signature is retained and no shared-IP pre-authentication gate denies valid actors. The existing 1 MiB input ceiling remains. Minute windows permit adjacent-window bursts; live proxy behavior and evaluator scoring remain unverified. See [bonus analysis](docs/EVALUATOR_AUDIT.md#task-9-bonus-opportunity-analysis).

Failed-authentication and invalid-webhook accounting use a separate two-connection PostgreSQL pool with a two-request concurrency cap, 250 ms lock timeout, 500 ms statement/connection timeout and 800 ms query timeout. Saturation or accounting failures return 429 for those invalid attempts. This adds at most two database connections per API process beyond `DB_POOL_MAX`. Unsupported webhook content types (415) and oversized bodies (413) rejected by the parser before pre-validation do not consume a bucket.

Pre-remediation Task 9 verification passed 207/207 tests (65 unit, 142 real PostgreSQL/PostGIS integration tests), including all 200 baseline tests. Fresh-session Codex review also passed the suite and found one Medium and three Low defects. The first four fixes are described in D13; focused remediation verification passed 55/55 and full regression passed 214/214 (69 unit, 145 real integrations). A subsequent fresh-session Codex review reproduced signed replay quota exhaustion and failed-authentication pool starvation, prompting the final scoped fixes above. No bonus score has been officially verified; updated CI passed; official live bonus verification remains pending.

## Simulator and end-to-end checks (Task 8)

Run against an isolated local or explicitly authorized evaluation environment. The simulator creates persistent synthetic actors and orders through HTTP and does not clean up by mutating the database. Enable `ENABLE_EVAL_ACTORS=true` on the target and provide the matching `PAYMENT_WEBHOOK_SECRET` through your ignored `.env` or process environment. Start the database, migrate and start the API and worker using the setup above.

```powershell
npm run simulate
```

Defaults exercise the G2 requirement of 200 orders and 100 moving riders, with order submissions spread over 120 seconds and pings approximately every five seconds. The script uses the evaluator actor hook, Bearer tokens, idempotent order creation, signed payment and replay rejection, legal transitions, rider offer lookup/acceptance, a sampled SSE snapshot, assignment/location/ETA events and reconnect replay. It reports delivered and assigned counts, observed duplicate/capacity violations, pings and local READY-to-accept latency. A failed check returns a nonzero exit with progress counts. This script is distinct from the M4 300-order/100-rider benchmark and does not establish database-wide invariant evidence by itself.

| Simulator environment | Default |
| --- | --- |
| `SIMULATOR_URL` | `http://127.0.0.1:3000` (HTTPS required for non-loopback targets) |
| `SIMULATOR_RIDERS` / `SIMULATOR_ORDERS` | 100 / 200 |
| `SIMULATOR_DURATION_MS` | 120000 |
| `SIMULATOR_PING_MS` | 5000 |
| `SIMULATOR_TIMEOUT_MS` | 240000 |
| `SIMULATOR_SEED` | 42 (movement geometry; IDs and signing timestamps remain unique/current) |
| `SIMULATOR_CHECK_AI` | false; set true only with a configured legitimate tool-capable provider to ask both support questions on one order |

For a short isolated smoke test on PowerShell, set `$env:SIMULATOR_RIDERS='4'`, `$env:SIMULATOR_ORDERS='6'`, `$env:SIMULATOR_DURATION_MS='3000'`, then run `npm run simulate`. Clear the overrides before the full G2 run. AI endpoint success is only live-provider evidence if the server is actually configured with a legitimate provider; missing configuration and provider errors fail the enabled check.

## Deployment instructions and release status

Use a continuously running Node 22 container or equivalent runtime with a persistent PostgreSQL 15+/PostGIS database. A static-site-only or sleeping runtime cannot reliably keep the dispatch worker active. Build with `docker build -t tomato-live .`. Configure the production environment with `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT`, `DATABASE_URL`, `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `ENABLE_EVAL_ACTORS=true` for evaluation, and the three LLM provider settings. Set `DB_POOL_MAX` within the database connection budget across processes. Use the hosting platform's secret settings and the evaluator's specified webhook secret rather than putting values in Docker commands or source control.

Run the migration command `node dist/db/migrate-cli.js` against the target database using the built image before starting `node dist/server.js`. Use persistent DB storage, a TLS-enabled public URL and an SSE-compatible proxy with buffering disabled and idle timeout longer than the heartbeat interval. Verify `/health`, `/ready`, `/docs`, the simulator, process restart with the same DB and streaming replay via public HTTPS. Keep the service available through the displayed 31 Jan deadline. See [the evaluator/release audit](docs/EVALUATOR_AUDIT.md) for all checks and remaining assumptions. The local compiled runtime, fresh migrations, G2 HTTP run and restart checks passed. Production-image CI smoke verification is tracked in GitHub Actions; local Docker is unavailable. Railway deployment, public HTTPS and live AI smoke verification have passed. Official evaluator verification remains pending.

## Verification

- `npm run test:unit` runs the Fastify, configuration and order state-machine tests.
- Create a dedicated integration-test database whose name ends in `_test` (for example, `docker compose exec db createdb -U tomato tomato_live_test`). Set `TEST_DATABASE_URL` in the process environment or an ignored `.env.test.local` file. The integration suite applies migrations; constraint tests roll back transactions and order concurrency tests clean up only their committed, randomly identified fixtures. A missing database fails the suite explicitly.
- `npm run test:integration` runs real PostgreSQL/PostGIS tests.
- `npm test` runs all tests, including the database tests.
- The M3 integration workload runs 100 authenticated riders at five-second intervals for 120 seconds, records accepted pings and HTTP latency, and reports the nearest-rider query plan.
- `npm run typecheck`, `npm run lint`, and `npm run build` verify strict compilation and linting.
- GitHub Actions configures an isolated PostGIS service for the same checks.

## Feature status

Foundation, Task 2 order service/routes, M1 JWT authentication/authorization, HOOK1 evaluator actor seeding, Task 3 signed payment webhook, Task 4 rider location ingestion, Task 5 durable dispatch and rider assignment, Task 6 SSE tracking and pickup ETA, and Task 7 grounded AI support are implemented and independently reviewed. Post-pickup ETA supports optional delivery destinations while preserving compatibility with existing evaluator requests. Live AI provider verification passed. Official evaluator verification remains pending. See [progress](docs/PROGRESS.md), [architecture](ARCHITECTURE.md), [specification](docs/SPEC.md) and [AI usage log](docs/AI_USAGE.md).

Task 8 (`1e7d24c`) passed [full CI and production-container smoke verification](https://github.com/sarthak0065/tomato-live/actions/runs/51323397510). Task 9 implements B3 rate limiting; final targeted Codex review (same-model) passed with 11 focused and 216 full regression tests on native Windows PostgreSQL/PostGIS, including all 200 baseline tests. Type checking, lint and build passed. Updated CI passed. D14 implements B1 route pairing and B2 surge-aware assignment. Live evidence and remaining limitations are recorded in the evaluator audit. No individual bonus point allocation is specified.

Local verification on 22 Dec 2026 after Antigravity's independent PASS verdict: 25 tests passed (15 unit and 10 real PostgreSQL/PostGIS integration), type checking, linting, build, dependency audit, compiled migration and HTTP smoke test passed. [Foundation GitHub Actions run 51053051767](https://github.com/sarthak0065/tomato-live/actions/runs/51053051767) passed with a real PostGIS service. Local app container execution remains unverified.

Task 2 independent review: PASS. Antigravity ran all 32 unit tests, type checking and lint; Codex independently reran all 65 tests (32 unit, 33 real PostgreSQL/PostGIS integration including fixture-authenticated HTTP tests), type checking, linting, build, audit and compiled server readiness/OpenAPI/fail-closed smoke checks. All passed, including [Task 2 GitHub Actions run 51059943665](https://github.com/sarthak0065/tomato-live/actions/runs/51059943665) with a real PostGIS service.

M1/HOOK1 independent review: PASS (owner-supplied Antigravity verdict). Local verification rerun: 83/83 tests passed (41 unit and 42 real database integration), type checking, lint, build and audit passed. Compiled server smoke verified required secret, flag default off, real evaluator actor seeding, owner/cross-owner JWT access, operator admin token and OpenAPI security. [M1/HOOK1 GitHub Actions run 51063916452](https://github.com/sarthak0065/tomato-live/actions/runs/51063916452) passed with a real PostGIS service.

Task 3 independent review: PASS (zero findings, owner-supplied verdict). Antigravity passed all 45 unit tests, type checking, lint and build, and inspected the integration tests without running them because `TEST_DATABASE_URL` was unavailable. Codex reran all 110 tests (45 unit, 65 real PostgreSQL/PostGIS integration), type checking, lint and build successfully before publication.

Task 4 independent review: PASS (zero findings, owner-supplied verdict). Antigravity independently verified code, all 45 unit tests, type checking, lint and build. It could not execute integration tests because `TEST_DATABASE_URL` was unavailable. Codex reran all 143 tests (45 unit, 98 real PostgreSQL/PostGIS integration), type checking, lint and build successfully before publication. The 100-rider local workload accepted all 2,400 pings in 120.0 seconds on both measured runs. Initial p95 latency was 72.7 ms, max 128.4 ms; post-review p95 was 87.2 ms, max 134.4 ms. Geography-index query execution was 8.599 ms initially and 11.663 ms on the post-review run. These local in-process HTTP measurements do not establish deployed performance; live verification remains pending.

Task 5 independent review: PASS (zero findings, owner-supplied verdict). Antigravity passed 45 unit tests, type checking, lint and build but could not execute integration tests without `TEST_DATABASE_URL`. Codex reran 155/155 tests (45 unit, 110 real PostgreSQL/PostGIS integration), type checking, lint and build before publication. Migration 002 passed on fresh and Task 4 upgrade databases with existing order/job/rider data preserved and idempotent reruns. Both local four-worker workloads assigned all 300 orders to 100 moving riders over 120.0 seconds, with initial p95 1103.5 ms and max 1580.0 ms; post-review p95 1013.9 ms and max 1322.0 ms. Repeated invariant observations found zero double assignments or capacity violations. These local measurements do not establish deployed performance; live verification remains pending.

Task 6 independent review: PASS (zero findings, owner-supplied verdict). Antigravity passed 47 unit tests, type checking, lint and build but could not run integration tests without `TEST_DATABASE_URL`. Codex reran 167/167 tests (47 unit, 120 real PostgreSQL/PostGIS integration), type checking, lint and build before publication. Both local 100-stream HTTP workloads delivered 1,000/1,000 location events in order over 5.5 s. Initial p95 554.2 ms, max 561.7 ms; post-review p95 558.5 ms, max 568.8 ms write-start-to-read. Peak pool usage was 16 connections and no connections remained checked out or waiting after cleanup. Separate-process delivery and replay/poll boundary passed. The brief requires a sensible updating ETA but does not explicitly define post-pickup estimation or destination coordinates. Pickup ETA is implemented; delivery-leg estimation and deployed evaluator verification remain unresolved.

Task 7 initial local verification: 195/195 tests passed (60 unit, 135 real PostgreSQL/PostGIS integration), type checking, lint and build passed. Antigravity independently reported PASS with zero findings and 60 unit tests, type checking, lint and build passing; its DB integration and live provider execution were unavailable. The original post-review rerun was blocked by the unavailable WSL database. Following restoration with native Windows PostgreSQL 15.20/PostGIS 3.5.3, Codex reran all 195 tests successfully (60 unit, 135 integration), plus type checking, lint, build and diff check. Provider tests use deterministic application and HTTP doubles. No configured live LLM credentials; live provider and D5 post-pickup ETA coverage remain unresolved. Prior Task 6 commit and CI success were reconfirmed before Task 7 publication.

Task 7 published as `7751387`. [CI run 51314058400](https://github.com/sarthak0065/tomato-live/actions/runs/51314058400) passed. Task 8 simulator unit and isolated real HTTP integration/restart tests passed (5/5). Local compiled G2 workload on Windows Node 22.24.0, PostgreSQL 15.20/PostGIS 3.5.3 (pool max 10): 200/200 orders created, assigned and delivered, 100 moving riders, 2,401 accepted pings, zero observed duplicate assignment/capacity violations, p95 READY-to-accept 499.0 ms, max 1,296.2 ms, elapsed 120.006 s. Sample SSE ordering/replay verified. Fresh database migrations applied and reran, and the compiled API restarted after abrupt process termination with all persisted counts unchanged. AI check skipped because provider credentials are unavailable. These measurements are local and do not establish deployed performance. Antigravity independently reported PASS WITH MINOR FINDINGS with zero code findings at all severities and verified all 200 tests. Docker smoke execution is tracked in GitHub Actions; live LLM, public HTTPS and official evaluator verification remain pending.

Task 8 full local suite: 200/200 tests passed (64 unit, 136 real PostgreSQL/PostGIS integrations), type checking, lint, build, YAML/Bash syntax and diff checks passed. Separate evaluator-shaped M4 workload assigned 300/300 orders to 100 moving riders in 120.0 s, p95 856.5 ms/max 1,334.6 ms, zero observed duplicate assignment/capacity violations. M3 accepted 2,400/2,400 pings over 120.0 s, p95 61.2 ms/max 309.1 ms. M5 delivered 1,000/1,000 ordered events over 100 streams in 5.4 s, p95 522.1 ms/max 530.0 ms, zero observed loss/duplicates and no checked-out/waiting connections after cleanup.

After independent review, Codex reran 200/200 tests (64 unit, 136 real DB integrations) against native Windows PostgreSQL 15.20/PostGIS 3.5.3 and passed type checking, lint, build and diff checks. The fresh M4 run assigned 300/300 without observed double assignment/capacity violations; M3 accepted 2,400/2,400 pings; M5 received 1,000/1,000 ordered deliveries. Public deployment, live LLM and official evaluator verification remain pending.
