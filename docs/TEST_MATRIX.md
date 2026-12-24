# Requirement-to-test traceability

Exact paths and fields come from SPEC.md. Test names are suggested identifiers. Live indicates deployed verification. See PROGRESS.md for execution status.


## Latest verification - 24 December 2026

Verified D14 deployment: `e686d43`, with a 260-test local regression and live bonus and simulator checks.

| Requirement | Actual verification | Result |
| --- | --- | --- |
| Engineering | Full local regression | 260/260 passed |
| Engineering | Type checking, lint, build and diff check | Passed |
| Engineering | Corrected D14 [GitHub Actions CI and Docker smoke](https://github.com/sarthak0065/tomato-live/actions/runs/51635619542) | Passed |
| M1 | Missing and invalid JWT over public HTTPS | Both HTTP 401 |
| M2, M6 | Live simulator order lifecycle and signed payments | Passed in completed runs |
| M3 | 100 moving riders, 10801 pings | Passed in completed 300-order run |
| M4, G1 | Local 300-order integration benchmark | 300/300 assigned in 120 seconds |
| M4 | Final live 300-order simulator | 300/300 assigned within 114.493 s of workload start; zero observed violations; 125.516 s including initialization |
| M5 | Sampled live SSE tracking | Passed; destination-aware ETA implemented and locally tested |
| M6 | Unsigned live payment webhook | HTTP 400, rejected |
| M7 | Actual provider execution for both support questions | Passed |
| M7 | Unauthenticated support request | HTTP 401, rejected |
| G2 | Live 200-order, 100-rider simulator | 200/200 delivered in 350.065 seconds |
| O2, SUB5 | Persistent database restart | Order count unchanged at 744; readiness restored |
| B3 | Local quota, replay and contention regressions | Passed; deployed bonus scoring unverified |
| B1, B2 | D14 geographic pairing and demand/slot selection | Targeted real-DB and live probes passed |
| SUB3 | Genuine commit dates | 3 of 5 required days |
| SUB4, SUB5 | Public HTTPS, readiness and OpenAPI | Passed |
| Engineering | Backend unit regression | 86/86 passed |
| Engineering | Frontend tracking regression | 18/18 passed |
| M3 | Latest local location workload | 2400 pings; p95 106.9 ms |
| M4 | Latest live four-worker simulator | 300/300 delivered; 584.286 s; p95 28.245 s; zero observed invariant violations |
| M5 | Latest local SSE workload | 100 streams; 1000/1000 ordered events; p95 551.0 ms |
| M5 | Live destination-aware workflow | Owner-confirmed; exact ETA measurements not recorded |
| B3 | Controlled live failed-authentication requests | HTTP 429 with Retry-After 60 observed |
| Engineering | Dashboard visual checks | Desktop 6/6; mobile 8/8; owner-confirmed |
| Engineering | Browser reconnect with subsequent event | Deferred |
| SUB1, SUB2, SUB6 | Owner walkthrough and final submission audit | Pending |

Completed live load runs observed zero duplicate assignments or capacity violations. An earlier 300-order attempt failed with a fetch error; its root cause remains unconfirmed.

Live simulator assignment p95 was 12.368 seconds for 200 orders and 13.982 seconds for 300 orders. These measurements include network and simulator scheduling overhead.

Official evaluator scoring, sustained daily capacity and hosting continuity are not independently verified.

The historical test records below remain unchanged. This section supersedes their outdated pending statuses.

## D14 additional dispatch and simulator verification

| IDs | Test evidence |
| --- | --- |
| B1, M4, G1 | Real PostgreSQL same-restaurant/two nearby destinations, preferential offer on an already assigned rider, concurrent active assignments within capacity, and subsequent incompatible order assigned elsewhere. |
| B2, M4, G1 | Actual three READY orders and two fresh one-slot riders; the second offer goes to spare nearby capacity under surge. |
| B2, M4, G1 | Two READY orders and three one-slot riders with no surge verify that pending offers do not concentrate on the nearest rider. Four READY orders and asymmetric one-/two-slot riders verify surge-specific preference for greater spare capacity. |
| M4, G2 | HTTP simulator uses bounded concurrent paced orders, independent rider polling and separate submission, assignment and delivery windows. Existing 300-order integration race workload remains. |

Both B1/B2 tests reproduced the missing behavior before implementation and passed afterward. Focused dispatch/simulator verification passed 3/3; complete suite 258/258 passed. The pending-slot correction added two red/green cases; focused 5/5 passed. First complete rerun had a simulator timeout (259/260); isolated simulator passed and the following complete suite passed 260/260, with typecheck, lint and build passing. Initial live B1/B2/B3 evidence and the 300-order benchmark are recorded in the evaluator audit.

## Task 1 foundation verification

| Requirement / decision | Actual verification | Result |
| --- | --- | --- |
| M1, D6 | Config defaults, routing, error envelope, validation failures, structured log redaction, `/docs` | 15 local unit tests passed (including health and readiness). JWT and feature authorization remain pending. |
| O2, M3, D2–D5, D7 | Real PostgreSQL/PostGIS migration concurrency/re-run, role and capacity constraints, geography distance, exact amounts and paid gate, idempotency uniqueness, payment event/order uniqueness, pending offer/active assignment uniqueness, jobs and tracking sequence/indexes | 10 local real-DB tests passed. Worker/acceptance races, ping and SSE tests remain pending. |
| SUB6, Engineering | Strict type checking, ESLint, build, compiled migration CLI and server smoke, dependency audit | Passed locally and foundation CI passed. Local Docker app execution remains unverified. |

These results establish foundation behavior only; mandatory feature and live-link evidence below remains planned.

Post-review verification: Antigravity reported PASS with 15/15 unit tests and successful type checking/linting. Codex reran all 25 tests (15 unit, 10 real PostgreSQL/PostGIS), type checking, lint, build, audit and compiled HTTP/migration smoke successfully. This preserves the distinction between local DB verification and pending deployed checks.

Remote foundation CI [run 51053051767](https://github.com/sarthak0065/tomato-live/actions/runs/51053051767) passed on commit `41d8cdf`, including PostGIS service startup and the full suite. The app's live deployment remains pending.

## Task 2 order verification

| Requirement / decision | Actual evidence | Result |
| --- | --- | --- |
| M2, D11 | 17 unit tests for every legal forward/cancel transition, illegal/terminal transitions and unpaid gate. | Passed |
| API1, M2, D11 | Real DB creation, original response after later status change, canonical amount/UUID equivalence, actor-scoped keys, conflict, simultaneous equivalent and conflicting requests, input/role rejection. | Passed |
| API2, API5, M2, D11 | Real DB role/ownership checks, legal path with payment/assignment fixtures, cancellation, delivery release, parallel READY, competing cancellation/pickup, status/job/event rollback under constraint failures. | Passed |
| M1, API1, API2, API5 | Four real DB HTTP tests using explicit test authenticator, rejected fabricated default auth, rejected invalid body/header without coercion, scope/payment checks and OpenAPI paths. Compiled server default-auth smoke returned 401. | Passed; JWT/evaluator-token and authenticated live contract deferred. |
| O2, M4, M5 | Initial READY creates one durable job; order transaction appends ordered status events; terminal cancellation fences queued/leased jobs and releases active assignment. | Passed for Task 2; actual worker, capacity races, SSE and ETA remain pending. |

Task 2 adds 40 tests (17 unit and 23 integration). Combined suite 65/65 passed against real PostgreSQL/PostGIS, with type checking, lint, build and audit passing. No changed migrations or previously existing tests. Antigravity reported PASS with 32/32 unit tests, type checking and lint passing; its database tests were inspected but not run. Codex then independently reran the full 65-test suite and all local checks successfully. [Task 2 CI run 51059943665](https://github.com/sarthak0065/tomato-live/actions/runs/51059943665) passed on `8398002` with a real PostGIS service.

## M1 and HOOK1 verification

| Requirement / decision | Actual evidence | Result |
| --- | --- | --- |
| M1, D6, D12 | Nine unit tests: signed four-role JWTs, explicit HS256, wrong algorithm/signature/issuer/audience, missing/invalid/expired claims, future/overlong lifetime, tampering and required configured secret. | Passed |
| M1, API1, API2, API5 | Real DB HTTP tests: missing/tampered/expired/unknown/mismatched-role JWTs return 401 with Bearer challenge, noncustomer creation denied, customer/restaurant cross-owner access denied, active assigned rider restrictions and admin read/cancel with trusted operator issuance. | Passed |
| HOOK1, D9 | Flag disabled 404 and OpenAPI exclusion; enabled exact unauthenticated shape; strict counts, sum, capacity and coordinates; reject admin/role override; verify three token roles, persisted actor IDs and fresh PostGIS rider positions, requested capacity; 100 riders/300 customers batch. | Passed |
| HOOK1, D9 | Two API instances share the source-IP DB counter; 60th allowed/61st denied, spoofed forwarding ignored, stale records cleaned; failed signing rolls back all seeded actors/riders/positions. | Passed |
| M1, API1, API2, API5, HOOK1 | Compiled server required-secret startup check, flag default off, real enabled endpoint, customer JWT creation/read, cross-owner denial, operator admin CLI and correct OpenAPI security. | Passed locally; deployed evaluation remains pending. |

M1/HOOK1 adds 18 tests (9 unit, 9 integration). Combined suite 83/83 passed (41 unit, 42 real DB integration), with type checking, lint, build and audit passing. Existing migrations and prior tests were preserved. Owner supplied independent Antigravity PASS with no blocking findings; Codex reran the full suite and static checks successfully. [M1/HOOK1 CI run 51063916452](https://github.com/sarthak0065/tomato-live/actions/runs/51063916452) passed on `0d03ece` with a real PostGIS service. M3 location ingestion and M4 worker behavior are still planned.

## Task 3 payment verification

| Requirement / decision | Actual evidence | Result |
| --- | --- | --- |
| HOOK3, M6, D7 | Real HTTP signature over original formatted JSON; forged/altered bytes, missing and malformed signature, signed stale/future timestamps and inclusive ±300s boundary; invalid requests leave order unpaid. OpenAPI includes exact path, event body and signature header. Four unit checks for missing/blank secret and preservation of configured bytes. | Passed locally |
| M6, D7 | Exact numeric token validation avoids rounding; wrong amount and raw excess precision rejected, zero and maximum money accepted. Unknown order, malformed/unsupported events and cancelled order rejected. | Passed locally |
| HOOK3, M6, D7 | Concurrent identical and distinct IDs wait on a real PostgreSQL order lock across two Fastify instances; each race yields one 200 and one 409, one marker/event. Sequential cross-order replay and simultaneous cross-order reuse rejected by global uniqueness. | Passed locally |
| M2, M6, D7 | Authenticated restaurant ACCEPTED rejected before payment and accepted after successful webhook; payment alone leaves status and tracking sequence unchanged. Real CHECK constraint failure after event insertion rolls back both writes, then retry succeeds. | Passed locally |

Task 3 adds 27 tests (4 unit, 23 real PostgreSQL/PostGIS integration). Initial 21 integration tests failed with the absent route before implementation and went green; enhanced contention tests observed both connections blocked by the real order lock before release. Antigravity independently reported PASS (zero findings), 45/45 unit tests, type checking, lint and build passing; it inspected the database tests but could not execute them without `TEST_DATABASE_URL`. Codex independently reran the full 110/110 suite (45 unit, 65 real PostgreSQL/PostGIS integration), type checking, lint and build after receiving the verdict. All passed. Deployed evaluator verification remains pending; publication CI results are tracked in GitHub Actions.

## Task 4 rider location verification

| Requirement / decision | Actual evidence | Result |
| --- | --- | --- |
| API3, M1, M3, D2 | Authenticated HTTP route and OpenAPI security, inclusive WGS84 bounds, strict numeric input, malformed/missing body, invalid sequence and timestamps, unauthorized roles, cross-rider and unknown/missing rider rejection. | Passed locally |
| M3, D2 | PostGIS longitude/latitude and SRID 4326, first insert and repeated upsert, current-row persistence and fresh database timestamp; stale/equal metadata leaves position and last-seen unchanged, microsecond and offset ordering, independent metadata and receipt-order updates. | Passed locally |
| M3, D2, M5 | Two real requests blocked on a held rider lock, then serialized and retained greatest sequence; active-order tracking events share the order transaction and monotonic cursor. Constraint-induced event failure rolls back position, cursor and all location events. Released assignments receive no events. | Passed locally |
| M3, D2 | Advisory nearest lookup uses caller radius, real geographic distance, stable rider ID, exclusion at 60 seconds, stale rider reactivation, active assignment capacity and absent position exclusion. | Passed locally |
| HOOK1, M1, M2, M6 | Existing evaluator actor and payment tests preserved, and evaluator-issued rider JWT updates the seeded position with capacity intact. | Passed locally |
| M3, O2, D2 | 100 authenticated riders, 24 batches at five-second cadence for 120.0 s: 2,400/2,400 accepted, all 100 fresh at sequence 23; p95 72.7 ms, max 128.4 ms in local in-process HTTP tests. Actual `EXPLAIN ANALYZE` used `rider_positions_geography_idx`, returned 100 candidates, 8.599 ms execution and 0.700 ms planning; assignment counting scanned the small fixture table. | Passed locally |

Task 4 adds 33 real PostgreSQL/PostGIS integration tests. Initial 31 cases failed before the route existed; nearest lookup separately failed before implementation. Antigravity independently reviewed code and reported PASS (zero findings); its 45/45 unit tests, type checking, lint and build passed. It could not execute integration tests without `TEST_DATABASE_URL`. Codex reran 143/143 tests (45 unit, 98 real PostgreSQL/PostGIS integration), type checking, lint, build and diff check after review; all passed. Post-review local workload accepted 2,400/2,400 pings in 120.0 s; p95 87.2 ms, max 134.4 ms, all 100 final rows fresh at sequence 23. `EXPLAIN ANALYZE` again used `rider_positions_geography_idx`, with 100 candidates, 11.663 ms execution and 1.880 ms planning. Assignment counting scanned the small fixture table. These measurements describe local in-process testing; deployed evaluator verification remains pending.

## Task 5 durable dispatch verification

| Requirement / decision | Actual evidence | Result |
| --- | --- | --- |
| API4, HOOK2, M4 | Exact pending-offer response, real JWT missing/cross-rider rejection, acceptance and replay, current status and event payload. | Passed locally |
| O2, M4, D3–D4 | `SKIP LOCKED` verified while job row held, expired lease reclaimed with a new fence and old owner fenced; retry after constraint-induced expiry insert failure, restarted worker processes persisted job, expiry job selects next rider and stale expiry cannot undo acceptance. | Passed locally |
| M4, G1, D4 | Nearest fresh rider in radius, capacity exhaustion, no candidates requeued and fresh rider reactivation, two acceptances visibly wait on one rider lock; real location mutation under competing rider lock; late acceptance rejected after lock wait; candidate goes stale waiting for job lock and is rejected; cancellation fences work. | Passed locally |
| M4, M5, D4 | One assignment event and cursor, rejected duplicate effects, real constraint-induced assignment-event failure rolls back assignment and permits retry. | Passed locally |
| O1, O2, M4, G1 | Four-worker local workload: 100 riders move every five seconds, 300 READY orders over 120.0 seconds, 300 assignments and completed deliveries, p95 1103.5 ms and max 1580.0 ms from READY event to assignment. Repeated observations before release found zero double assignment/capacity violations. | Passed locally |

Task 5 adds 12 real DB integration tests. Initial HOOK2 and later freshness regression observed red before relevant fixes. Antigravity reported PASS with zero findings, 45 unit tests and type checking/lint/build passing; unable to execute integration tests without `TEST_DATABASE_URL`. Codex independently reran 155/155 tests (45 unit, 110 real DB integration), type checking, lint, build and diff check after review; all passed. Post-review local M4 workload assigned 300/300 orders with four workers and 100 moving riders in 120.0 s (p95 1013.9 ms, max 1322.0 ms), zero observed double assignments or capacity violations. Concurrent M3 workload accepted all 2400 pings (p95 422.4 ms, max 593.9 ms); index query 22.185 ms. Migration 002 verified on a fresh database and a reconstructed Task 4 database with existing paid READY order, queued job and rider location preserved. Both passed readiness and idempotent migration rerun; temporary databases removed. Deployed evaluator verification remains pending.

## Task 6 real-time SSE and ETA verification

| Requirement / decision | Actual evidence | Result |
| --- | --- | --- |
| API6, M1, M5, D5 | Real HTTP streams, headers and scoped JWT authorization, missing/invalid token 401, cross-customer/unknown order 404, OpenAPI security, revoked rider and expired token closure. | Passed locally |
| M5, O1–O2, D5 | Consistent initial snapshot, ordered status/assignment/location/terminal events, 105-event paginated replay plus live transition, persisted ETA update, invalid/future/expired cursors snapshot, reconnect and controlled uncommitted write/rollback before committed transition. Separate Node OS writer delivered commits to two API instances. | Passed locally |
| M5, D5 | Exact PostGIS pickup ETA at provisional speed, missing and stale location gives null, picked-up lacks delivery target, completed gives zero. Existing dispatch assertion now verifies persisted assignment ETA. | Passed locally |
| M5, D5, Engineering | Idle heartbeat, client abort, auth expiry/revocation and app shutdown with active streams. Deterministic writable tests explicitly exercise drain, stalled sink timeout and abort cleanup. | Passed locally |
| M5, O2, D5 | Local actual HTTP load: 100 concurrent streams, 1,000/1,000 ordered event deliveries in 5.5 s, p95 554.2 ms and max 561.7 ms write-start-to-read, zero observed loss/duplication. Pool cap 16, peak checked-out 16 and waiting 85, zero checked-out/waiting after cleanup. | Passed locally |

Task 6 adds 12 tests (2 unit, 10 real PostgreSQL/PostGIS HTTP integration). Antigravity reported independent PASS with zero findings and passed 47 unit tests, type checking, lint and build; integration tests could not run without `TEST_DATABASE_URL`. Codex reran the full 167/167 suite (47 unit, 120 real integration), type checking, lint, build and diff check; all passed. Post-review SSE local workload: 100 streams, 1,000/1,000 ordered deliveries in 5.5 s, p95 558.5 ms, max 568.8 ms write-start-to-read, peak pool 16 total/checked-out and 84 waiting, cleanup zero checked-out/waiting; no observed loss or duplication. Existing auth, payment, location, order and dispatch behavior verified including the 120-second M3 and M4 workloads. The original brief requires updating and sensible ETA but does not specify tracking load count, customer delivery coordinates or explicit post-pickup ETA. D5 provides pickup ETA; post-pickup ETA compatibility and deployed evaluator verification remain pending.

## Task 7 grounded AI support verification

| Requirement / decision | Actual evidence | Result |
| --- | --- | --- |
| API7, M1, M7, D8 | Authenticated API and existing order-reader scope for customer, restaurant, admin and active rider; unknown/cross-customer and revoked rider scope denied before further data disclosure. No provider calls for initial unauthorized queries. OpenAPI required fields and Bearer security verified. | Passed locally |
| M7, D8, D5 | Deterministic model doubles requested both tools and selected a valid focus; sequential calls and same persisted snapshot, real status/payment, rider coordinates, fresh pickup ETA and stale/null fallback. Delay precedence tested for unpaid, restaurant pending, awaiting rider, offline, unknown, terminal. | Passed locally with provider doubles |
| M7, D8 | Cross-order tool, SQL or mutation tool, duplicate/missing tools, malformed output and injected false status/secret refused; unsupported focus produces safe read-only response. Unauthorized model output cannot modify response facts. | Passed locally with provider doubles |
| API7, D8 | Strict input validation for empty/malformed/extra/oversized question; missing config and provider failure 503, deadline/real client cancellation, concurrent cap and slot release. | Passed locally |
| M7, D8 | Local HTTP provider double verified exact API path, auth and tools, response size limit, invalid JSON, 429/500/401 failure mapping, timeout and refusal to redirect. | Passed locally with provider doubles |
| M7, D8 | Actual live model/tool execution | Blocked: all three required `LLM_*` settings absent; no live call performed |

Task 7 adds 28 tests (13 unit/provider protocol, 15 real PostgreSQL integration). Initial full suite 195/195 (60 unit, 135 integration), type checking, lint, build and diff check passed. Antigravity independently reported PASS (zero findings, 60 unit tests and static/build checks; no real DB or live model execution). After restoring the unavailable test database on native Windows PostgreSQL 15.20/PostGIS 3.5.3, Codex reran 195/195 tests (60 unit, 135 real integration) and static/build/diff checks successfully, including the M3, M4 and M5 workload regressions. Provider calls remain deterministic doubles in tests; live provider/evaluator verification and D5 delivery-leg ETA remain pending.

## Task 8 simulator and release verification

| Requirement | Test / evidence | Current outcome |
| --- | --- | --- |
| G2, O2 | `tests/unit/simulator.test.ts`: competition defaults, invalid config, seeded movement, SSE frame parsing. | 4/4 passed after red run. |
| G2, M1–M6, API1–API6, HOOK1–3 | `tests/integration/simulator.test.ts`: real HTTP simulator, worker, payments, offers, movement, ordered tracking and replay; API and database persistence after server restart. | Passed with native Windows PostgreSQL 15.20/PostGIS 3.5.3. |
| G2 | `npm run simulate` with 200 orders, 100 moving riders; report observed outcomes and latency. | Compiled local production API: 200/200 delivered, 2,401 accepted pings, zero observed double assignments/capacity violations; p95 499.0 ms/max 1,296.2 ms, 120.006 s. Sample tracking/replay verified. Read-only DB counts/invariants preserved after abrupt process restart. |
| M7, API7 | `SIMULATOR_CHECK_AI=true` exercises two support questions with a legitimate configured provider. | No provider configuration; blocked. |
| All mandatory IDs, SUB4–SUB6, O2 | [Evaluator audit](EVALUATOR_AUDIT.md), Docker, HTTPS, proxy, migrations, persistent DB, actual deployed hooks and official evaluator. | Native compiled fresh migrations and idempotent rerun, HTTP hooks and restart passed. CI Docker smoke step added and YAML/Bash syntax checked; execution is tracked in GitHub Actions for the reviewed Task 8 commit. Live checks pending. |

The original full suite attempt passed 64 unit tests but the 136 integrations could not start because the WSL PostgreSQL instance was unavailable. After native DB restoration, targeted simulator tests passed 5/5 and Task 7 195/195. Fresh full Task 8 suite passed 200/200 (64 unit, 136 real integrations), with type checking, lint, build, YAML/Bash syntax and diff checks passing. M3, M4 and M5 regressions passed, including 300/300 assignments with zero observed violations and 1,000/1,000 ordered SSE deliveries. G2 local measurements are described above. Antigravity independently reported PASS WITH MINOR FINDINGS (zero code findings of every severity) and verified 200/200 tests, including 136 real integrations. Codex then independently reran all 200 tests against verified native Windows PostgreSQL 15.20/PostGIS 3.5.3 with successful type checking, lint, build and diff checks. Public deployment, live provider and official evaluator verification remain pending.

## Task 9 bonus B3 verification

| Requirement / decision | Actual test or evidence | Result |
| --- | --- | --- |
| B3, D13, M1 | `tests/unit/config.test.ts`: default actor/auth-failure/webhook quotas, validated positive overrides, rejected zero/fractional values. | Passed after red run. |
| B3, D13, M1–M2 | `tests/integration/rate-limit.test.ts`: 12 concurrent requests across two instances and distinct source IPs with quota 2; exactly two created, ten 429 with Retry-After; separate actor still accessible; health unmetered. | Passed on real DB. |
| B3, D13, M1 | Failed authentication quotas shared across instances, direct source IP despite spoofed forwarding, verified actors unaffected; signed-token role mismatch creates no actor quota. | Passed on real DB. |
| B3, D13, HOOK3, M6 | Invalid webhook quota exhausted on same IP across two API instances; authenticated signed payment succeeds, replay returns 409, valid quota still enforced, exactly one paid event; oversized body remains 413. | Original 429 regression reproduced red, remediated test passed. |
| B3, D13, O2 | Stale minute reset; no cleanup on admission; controlled stale-row lock, nonblocking cleanup, concurrent 1,000-row batches, scheduled worker cleanup, active state retained. Verified actor admission remains one SQL round trip. | Passed on real DB; admission blocked before remediation. |
| B3, D13, M1 | `tests/unit/jwt-abuse.test.ts` wraps real JOSE verifier: exact bad signature and malformed token repeat avoid verification; 1,024-entry bound, TTL expiry, future-not-before revalidation and valid distinct credential. Real shared-IP test keeps legitimate traffic accessible after invalid failures. | Original repeat verification tests failed red; remediated tests passed. |
| B3, D13, O2 | Two OS child processes with observed row-lock waits compete for one remaining quota slot. | Passed, exactly one admission and one 429; final count 2. |
| B3, D13, O2 | Migration 003 on new native PostGIS databases, existing Task 8 simulator DB, idempotent rerun and readiness. | Passed; existing 200 delivered orders, 200 payments, 200 assignments and 100 positions preserved. |
| B3, D13, O2, M6 | Migration 004 fresh and upgrade from reconstructed 001–003 schema with real order, rider position and legacy mixed quotas; readiness and no-op rerun. Default-limit loopback HTTP unsigned flood with spoofed forwarding followed by signed callback and replay. | Passed. Legacy count 1,200 moved to invalid scope, other quota and business records preserved. 1,200 unsigned requests in 1.456 s: 120 HTTP 400, 1,080 HTTP 429. Signed 200, replay 409, exactly one event, PAID order. |
| B3, D13, M5 | Real SSE connection counted once, reconnect rejected at exhausted quota, existing connection still receives committed status after revalidation. | Passed on real DB/HTTP. |
| B3, D13, M6 | Concurrent signed replays and cross-order event reuse return 409 without consuming new-payment quota; a new distinct payment still succeeds, exhausted new-payment admission returns 429 with no event or paid marker, and retry succeeds after window reset. | Final remediation red/green on real DB. |
| B3, D13, M1–M2 | Hold the exhausted failed-authentication bucket row, send nine parallel invalid requests, observe actual DB lock wait and verify a legitimate order read returns 200 while invalid requests finish within the deadline without exhausting the business pool. | Final remediation red/green on real DB (previous response 500); dedicated abuse pool cap and queue checked. |
| B3, D13, G2, M1–M6 | Existing HTTP simulator integration now enables default quota enforcement. Compiled standalone 200/100 G2 workload before and after query optimization; all orders delivered, 2,401 pings; no observed double assignment/capacity violations, sample SSE replay verified. | Both runs passed. Optimized p95 542.6 ms/max 1,555.3 ms, 119.972 s. Prior Task 8 p95 499.0 ms/max 1,296.2 ms; initial unoptimized B3 p95 639.7 ms/max 4,759.1 ms. Local comparable settings, no live performance claim. |
| B1, B2 | Route-batching/surge semantics absent; see D13 and [bonus analysis](EVALUATOR_AUDIT.md#task-9-bonus-opportunity-analysis). | Deferred. |

Final scoped remediation: both new real PostgreSQL regressions failed before the fixes and subsequently passed. All 11 B3 integration tests passed, followed by the complete 216/216 suite (69 unit, 147 integration, including all 200 Task 8 cases). Final targeted Codex review (same-model) returned PASS after rerunning 11/11 and 216/216 with type checking, lint and build passing. Live verification remains pending.

Pre-remediation full regression 207/207 passed (65 unit, 142 real integrations), including all 200 prior cases; fresh-session Codex review reran 207/207 and returned FAIL despite green tests (1 Medium, 3 Low). The remediation focused suite passed 55/55 and full suite passed 214/214 (69 unit, 145 real PostgreSQL/PostGIS integration tests). Two additional compiled native G2 runs delivered 200/200 with 100 riders, 2,501 and 2,401 pings respectively, zero observed duplicate assignments/capacity violations and sampled SSE replay verified; p95 591.3/587.2 ms, max 1,018.1/2,502.0 ms. Fresh 001–004 migration and idempotent rerun passed both times. Complete results and comparative limitations are tracked in PROGRESS and EVALUATOR_AUDIT. Fresh-session Codex re-review and live bonus scoring pending; no individual bonus point allocation specified. Antigravity unavailable.

| ID | Planned test/evidence | Level | Live |
| --- | --- | --- | --- |
| O1 | `dispatch_nearest_free_within_seconds`, `order_one_rider_only`, `rider_capacity_never_exceeded`, `tracking_eta_updates` | Integration/load | Yes |
| O2 | `ready_enqueues_without_inline_dispatch`, `worker_recovers_pending_job_after_restart`, `location_ping_ingested`, `sse_gateway_delivers` | Integration | Yes |
| API1 | `post_orders_requires_idempotency_key`, `same_key_same_order`, `same_key_different_body_rejected` | API/integration | Yes |
| API2 | `post_order_status_legal_and_illegal_transitions`, `status_role_scope` | API | Yes |
| API3 | `post_rider_location_validates_actor_and_coordinates` | API | Yes |
| API4 | `post_offer_accept_current_unexpired_only`, `late_accept_rejected` | API/race | Yes |
| API5 | `get_order_has_id_status_total`, `get_order_scope` | API | Yes |
| API6 | `track_sse_auth_owner_events_and_eta` | API/integration | Yes |
| API7 | `support_ask_uses_authorized_tools`, `support_never_invents_status` | API/tool mock | Yes |
| HOOK1 | `eval_actors_flag_controls_route`, `eval_actors_exact_shape_no_extra_auth`, `eval_admin_token_prevented`, `eval_capacity_and_fresh_near_positions`, `eval_count_bounds_and_rate_limit` | API contract | Yes |
| HOOK2 | `rider_offers_exact_offer_id_order_id_shape_and_scope` | API contract | Yes |
| HOOK3 | `payment_raw_body_hmac_t_v1_contract`, `forged_signature_rejected`, `replayed_event_409_no_second_effect` | API/integration | Yes |
| M1 | `jwt_roles_all_four`, `invalid_input_rejected`, `consistent_error_envelope`, `openapi_documents_routes` | API | Yes |
| M2 | `state_path_and_cancellation`, `illegal_transition_rejected`, `concurrent_idempotent_creation` | Unit/integration | Yes |
| M3 | `100_riders_ping_every_5_seconds`, `nearest_rider_query`, `silent_60_seconds_offline`, `optional_metadata_stale_ping_ignored`, `no_metadata_receipt_order` | Integration/load | Yes |
| M4 | `ready_offer_nearest_in_radius`, `offer_expires_at_30_seconds_and_moves_on`, `parallel_accept_zero_double_assignment`, `parallel_accept_capacity`, `accept_expiry_race_after_lock_wait`, `worker_crash_recovery`, `evaluator_100_riders_300_orders_120_seconds` | Integration/load | Yes |
| M5 | `customer_receives_location_and_status`, `eta_updates`, `other_customer_cannot_subscribe`, `reconnect_behavior`, `cross_process_sse_snapshot_replay`, `snapshot_commit_race_no_loss` | Integration | Yes |
| M6 | `payment_signature_and_timestamp`, `payment_idempotent`, `order_acceptance_waits_for_payment`, `concurrent_duplicate_webhooks`, `distinct_event_ids_same_order`, `amount_mismatch_rejected`, `forged_and_replayed_webhooks_rejected` | Integration | Yes |
| M7 | `where_is_my_order_grounded`, `why_late_grounded`, `delay_reason_for_ops`, `tool_failure_does_not_fabricate`, `provider_failure_is_explicit`, `live_provider_tool_call` | Integration/tool mock + live provider | Yes |
| G1 | Race suite with multiple workers, concurrent accept, expiry, retry, and capacity contention | Integration | Recommended |
| G2 | Simulator creates 200 orders and 100 moving riders; report outcomes and invariant violations | Load script | Recommended |
| B1 | If selected: two compatible orders on one rider and route; no capacity or assignment breach | Integration | Yes |
| B2 | If selected: surge-aware selection changes decision predictably | Integration | Yes |
| B3 | If selected: request limit enforced without breaking evaluator hooks or tracking | API/load | Yes |
| SUB1 | Owner checks dates, solo rule, and explains shipped code | Manual | N/A |
| SUB2 | 20-minute mock walkthrough covers the three named questions and evidence | Manual | N/A |
| SUB3 | Public repo creation timestamp, commit history, secret-history scan | Manual | N/A |
| SUB4 | Verify GitHub URL, working solution URL, and 3-line/600-character description before submit | Manual | Yes |
| SUB5 | Incognito smoke test and uptime monitoring through stated date | Manual/monitor | Yes |
| SUB6 | README setup, `.env.example`, test logins, feature status, AI log; architecture diagram/model/trade-offs; exact route/tool-name audit; secret scan | Docs/manual | Yes |

## Review regression scenarios

Run concurrency tests against real PostgreSQL using independent connections/processes and barriers or explicit lock waits. Assert committed database state and HTTP results, not just request success counts.

| Requirement / decision | Scenario and acceptance evidence |
| --- | --- |
| M4 / D3–D4 | Two workers attempt to offer the same READY order. Exactly one PENDING offer and one expiry job for that offer survive. Direct conflicting inserts violate the partial uniqueness constraints. |
| M4 / D4 | Accept competes with expiry. Hold the relevant lock until after deadline; even a transaction begun before expiry rejects late acceptance. Test accept-first and expiry-first outcomes, including duplicate expiry jobs; never both an active assignment and a replacement offer. |
| M4 / D4 | By separate connections, accept offers for multiple orders against a rider with capacity 2 and one existing active assignment. At most one succeeds; active count remains ≤2. Deliver/cancel and retry release once. |
| O2, M4 / D3 | Kill worker after claim, before transaction commit, after offer/expiry commit, and after expiry scheduling. Reclaim expired leases, fence stale owner, process due expiry and recover without duplicate effects. |
| HOOK3, M6 / D7 | Concurrent identical signed event IDs yield one success and one 409. Concurrent distinct event IDs for the same unpaid order also yield one success and one 409. Replay same event ID for a different order cannot pay it. Verify exactly one paid marker/event and no duplicate transition. |
| HOOK3, M6 / D7 | Forged signature, altered raw body, stale timestamp, wrong amount, unknown order and unauthorized type do not mark order paid; ACCEPTED before payment is rejected. Verify precise amount comparison. |
| HOOK1 / D9 | Route disabled by default; enabled request with documented shape and no auth header succeeds. Unexpected admin field/role is rejected; decode all returned JWTs, verify only requested customer/restaurant/rider roles, exact response keys, and capacity persisted. Invalid counts, coordinates and capacity fail; limiter accepts expected legitimate batches including 100 riders and 300 customers. |
| HOOK1, M3 / D9 | Seed riders within 100 m of supplied coordinates; last-seen is fresh using database time, riders eligible immediately, requested capacity persists. |
| M3 / D2 | Simulate 100 riders with one ping every 5 seconds for 120 seconds (about 2,400 pings); report successful writes, latency and query plan. Exclude silent riders at 60 seconds. Stale optional metadata is ignored; without metadata verify receipt-order behavior. |
| M4 / D3–D4 | Evaluator-shaped load: 100 riders, 300 orders submitted over 120 seconds; keep riders moving and cycle completed assignments to exercise capacity. Report attempted/successful orders, assignment latency, and **zero double assignments and zero capacity violations** throughout (transaction audit/repeated observations, not only final rows). Separate G2 simulator retains its 200-order/100-rider requirement. |
| M5 / D5 | Separate API/SSE and worker processes on same DB. Commit status/assignment/location during snapshot setup and polling; every subsequent event arrives in increasing per-order ID order. Rollbacks emit nothing. Disconnect/reconnect with Last-Event-ID, test invalid/expired cursor snapshot, heartbeat, revoked access and no missed commits. |
| M7 / D8 | Tool access scoped to JWT and requested order; prompt injection or another customer's ID cannot disclose facts. Verify reason precedence and UNKNOWN/NONE when appropriate; provider outage/missing tool call yields explicit error. Demonstrate live provider tool execution separately from mocked tests. |
## Rubric acceptance checklist

| Rubric area | Minimum convincing evidence |
| --- | --- |
| API/auth (10) | Four role tokens, validation/error examples, `/docs`, exact endpoint smoke test |
| State/idempotency (15) | Illegal-transition rejection and concurrent same-key request evidence |
| Location (10) | Ping load, nearest query plan/latency, 60-second cutoff |
| Dispatch (20) | 100 riders / 300 orders over 120 seconds, zero double assignment/capacity violations, late accept and recovery results |
| Realtime/ETA (15) | Observed SSE location/status events and ETA changes on live link |
| Payment (10) | Signed success, forged signature failure, duplicate/replay behavior on live link |
| AI (10) | Live provider tool-call trace matched to real order; unknown facts and failures handled explicitly |
| Engineering (10) | CI tests, reproducible Docker deployment, README/architecture, clean secret scan |
| Bonus (+30) | At least one chosen feature demonstrated live without regressing mandatory behavior |
