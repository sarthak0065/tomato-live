# Task 8 evaluator and release audit

Source: the five owner-supplied competition screenshots, transcribed in [SPEC.md](SPEC.md). No separate original image files are tracked in the repository. The screenshots define the paths and three hook shapes but leave most normal-route schemas unspecified. D2–D12 in [DECISIONS.md](DECISIONS.md) record the approved implementation assumptions. Evidence below refers to local code, real-database test runs, the completed local HTTP simulator and published CI through Task 7. Historical evidence is retained below. Current deployed verification is recorded in the latest release audit; official evaluator success remains unverified.


## Latest release audit - 24 December 2026

Verified D14 application commit: `e686d43`. Initial and corrected D14 [CI and Docker smoke](https://github.com/sarthak0065/tomato-live/actions/runs/51635619542) passed.

Live URL: https://tomato-live-production-4fdab5ba.up.railway.app

| Requirement | Latest evidence | Status |
| --- | --- | --- |
| O1, O2 | Deployed API, persistent PostGIS and asynchronous dispatch worker | Operational; sustained daily capacity unverified |
| M1 | Missing and invalid JWT rejected with HTTP 401 | Live smoke passed |
| M2 | Completed order lifecycle through live simulator | Sampled live verification passed |
| M3 | 100 moving riders and 2317 accepted pings in final 300-order run | Live functional verification passed |
| M4 | 300/300 assignments within 114.493 s of workload start; zero observed duplicate assignments or capacity violations | Live 120-second assignment-window target demonstrated |
| M5 | Sampled live SSE tracking verified | Destination-aware ETA implemented; live workflow owner-confirmed |
| M6 | Signed payments exercised by simulator; unsigned webhook rejected with HTTP 400 | Live smoke passed |
| M7 | Both support questions verified using configured live LLM | Live smoke passed |
| G1 | Real PostgreSQL concurrency regression tests passed | Local verification passed |
| G2 | 200/200 delivered with 100 moving riders | Live functional verification passed |
| B1, B2 | D14 geographic route pairing and demand/availability-aware assignment | Local and live probes passed; official scoring pending |
| B3 | Rate limiting deployed; local quota and contention regressions passed | Live HTTP 429 observed; official bonus scoring pending |
| SUB1, SUB2 | Owner code review and walkthrough | Pending |
| SUB3 | Public repository; genuine commits on 22, 23 and 24 December | Two additional commit days required |
| SUB4 | Public HTTPS and OpenAPI verified | Description and submission pending |
| SUB5 | Database restart retained 744 orders; readiness restored | Hosting continuity owner-confirmed |
| SUB6 | Release documentation being finalized | Final audit pending |

### Live performance evidence

| Workload | Delivered | Assignment p95 | Maximum | Elapsed |
| --- | --- | --- | --- | --- |
| G2-shaped, 100 riders | 200/200 | 12.368 s | 19.204 s | 350.065 s |
| M4-shaped, 100 riders | 300/300 | 13.982 s | 22.809 s | 543.884 s |
| Latest four-worker run | 300/300 | 28.245 s | 77.302 s | 584.286 s |
| Final D14, 100 riders | 300/300 | 6.517 s | 8.604 s | 125.516 s |

All three completed runs observed zero duplicate assignments or capacity violations. An earlier 300-order attempt failed with a fetch error; the root cause remains unconfirmed.

The historical live simulator serialized creation, retries, payment and READY transitions; its total elapsed time includes API round trips, polling and delivery. The revised simulator schedules up to six submissions concurrently and decouples rider processing from polling, reporting READY submission duration, last acceptance, assignments within 120 seconds, READY-to-accept p95/max and delivery duration separately. These client measurements include network overhead and do not establish isolated worker latency or sustained 50,000-order daily capacity. Direct access to the Railway private database was unavailable from the external benchmark host.

D14 initial live commit `3b1086b` passed readiness and isolated live checks for B1 (two simultaneous accepted compatible orders on the same rider), B2 (three READY orders spread across both one-slot riders and delivered) and B3 (40 invalid requests received 429, legitimate customer read 200). The first 300-order client attempt aborted before READY; a bounded retry delivered 300/300 in 154.025 s, 244 assignments within 120 s, submission 111.045 s, last acceptance 146.787 s, delivery window 147.999 s, p95 59.714 s and maximum 80.556 s, zero observed invariant violations and live AI/SSE verified. The concentration of pending offers prompted two additional failing-then-passing local regressions and a free-slot recheck under rider lock. Final performance verification follows publication of that correction.

The final corrected live commit `e686d43` passed with 110-second scheduled submissions, actual READY submission window 111.136 s, assignment window 114.493 s (300/300 within 120 s), and delivery window 115.540 s. Full elapsed including setup was 125.516 s. The run accepted 2,317 rider pings, observed zero duplicate assignments and capacity violations and verified live AI and SSE. Final isolated B1 and B2 probes passed; B3 returned 36 HTTP 401 and four HTTP 429 across 40 invalid requests, with the subsequent legitimate order read returning 200. The local 300-order integration benchmark also passed; these are separate local and deployed measurements.

### Release conclusion

The application is deployed and functional under the completed smoke and simulator checks, including the 120-second assignment window. Official evaluator results, live bonus scoring, sustained daily capacity, complete owner walkthrough and the five-day commit requirement remain outstanding.

Historical sections below describe evidence at the time of their execution. This latest release audit supersedes outdated pending statuses.

## Contract compliance

| Requirement | Confirmed implementation and local evidence | Assumptions or remaining evidence |
| --- | --- | --- |
| O1, O2 | Order API, persisted queue/worker outside HTTP dispatch, PostGIS ingestion, SSE gateway. Prior 300-order workload established local dispatch latency within seconds. | 50,000 orders/day is operating context; deployed throughput and availability are unmeasured. |
| M1 | Four JWT roles, resource scope, HS256/expiry verification, Zod validation and consistent error envelope. Auth/eval integration and OpenAPI tests previously passed. | D12 uses evaluator JWTs and operator issuance; no public login contract given. Verify live authorization and `/docs`. |
| M2 | Legal ordered states, payment gate, cancellation and immutable actor-scoped idempotency; real DB concurrency tests previously passed. | D11 defines actor permissions, cancellation rules, payload and 201 replay; screenshot does not specify these details. |
| M3 | PostGIS WGS84 points, efficient spatial index, database-time 60-second cutoff, previous 100-rider ping workload. | D2 `{lat,lng,sequence?,timestamp?}`, receipt-order default, stale metadata ignored; no evaluator payload or metadata specified. |
| M4 | READY enqueues durable job, nearest available rider in radius, 30-second offers, capacity/assignment locking and lease recovery. Previous contention and 300-order tests verified invariants. | D3–D4 5000m default radius, restaurant pickup geography, spheroidal distance then rider-ID tie, exhaustion rounds/backoff, 30s expiry and 200/409 responses are provisional. Missing pickup position retries. |
| M5 | Authorized SSE with committed status, assignment and location events; prior cross-process/replay/load tests passed. | D5 frame and reconnect schema, pickup-only ETA at 25 km/h. No delivery destination specified or stored; post-pickup ETA is null. This leaves full journey ETA evaluator coverage unresolved. |
| M6 | HMAC-SHA256 over original body, constant-time compare, unique provider event ID and atomic first-payment guard; prior forgery, amount and concurrency tests passed. | D7 inclusive ±300s, exact decimal number/string, unpaid PLACED eligibility, 200 success and 409 replay are provisional. Evaluator signing secret must be injected from screenshot #2. |
| M7 | Implemented authorized support using actual persisted data, two read-only tools and deterministic delay reasons; 195-test run included real DB with provider doubles. Task 7 independently reviewed and CI passed. | D8 request/response/tool names and provider parameters are provisional. Owner confirmed no live provider credentials. Live LLM verification remains blocked. |
| API1 | `POST /api/orders`, `Idempotency-Key`. | D11 `{restaurant_id,total}`, `{id,status,total}`, 201; exact ordinary request schema unspecified. |
| API2 | `POST /api/orders/:id/status`. | D11 `{status}`, 200; role/transition error codes provisional. |
| API3 | `POST /api/riders/:id/location`. | D2 fields above; 200 `{"status":"ok"}` or `{"status":"ignored"}`. |
| API4 | `POST /api/riders/:id/offers/:offerId/accept`. | D4 no required body, 200 `{"status":"ok"}`, same-rider repeat idempotent; expired/ineligible 409. |
| API5 | `GET /api/orders/:id` returns `id`, `status`, numeric `total`. | Authorized order scope and 404 policy under D11–D12. |
| API6 | `GET /api/orders/:id/track` SSE and `/docs` OpenAPI JSON. | Events `snapshot`, `status`, `assignment`, `location`; decimal `id`, JSON `order_id,status,rider_id,location,eta_seconds`. `Last-Event-ID` replay; invalid/unavailable cursor snapshot, 15s heartbeats, 500ms polling. Live proxy test missing. |
| API7 | `POST /api/support/ask`, where/why questions from read-only tools. | D8 `{order_id,question}` → `{order_id,answer,status,delay_reason,eta_seconds}`; `get_order_context`, `get_delay_reason` are chosen names because screenshot supplies none. 502 invalid model output, 503 provider unavailable. |
| HOOK1 | Exact `POST /api/eval/actors` with `riders,restaurants,customers,near:{lat,lng},rider_capacity`; response rider `{id,token,capacity}`, restaurant/customer `{id,token}`. Flag default false, no extra auth, no admin minting. | D9 bounded counts/capacity, per-source database-backed seeding rate limit, fresh near positions and restaurant origin. Deployment must enable flag. |
| HOOK2 | Exact `GET /api/riders/:id/offers` → `{"offers":[{"offer_id","order_id"}]}`. | Bearer rider ownership and unexpired pending-only filtering, D4. |
| HOOK3 | Exact `POST /api/payments/webhook`, `{"id","type":"payment.succeeded","data":{"order_id","amount"}}`, `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret,"<t>.<raw body>")>`. | D7 choices above; correct deployed secret and real evaluator execution pending. |
| G1 | Real PostgreSQL integration tests for dispatch races, offer expiry, multiple-worker recovery, capacity and cancellation. Native Windows post-review Task 7 rerun passed all previous tests. | Deployed/evaluator concurrency verification pending. |
| G2 | `npm run simulate` defaults to 200 orders/100 moving riders, actual HTTP lifecycle, sample ordered SSE/replay and optional AI questions. Local compiled production API run completed all 200 orders in 120.006 s with 2,401 pings and zero observed invariant violations. | AI check disabled because no provider credentials are configured. Deployed simulator run pending. |
| SUB1–SUB2 | Solo/AI-assisted rules and 20-minute walkthrough tracked in harness and README. | Owner must verify and explain every shipped line. Project/walkthrough each 50%. |
| SUB3 | GitHub API confirmed `sarthak0065/tomato-live` is public, default branch `main`, created 22 Dec 2026 11:31:33 UTC (17:01:33 IST), after the displayed 21 Dec unlock. Task 7 published; 16 genuine commits scanned. No selected credential patterns or private local config paths found in tracked history. | Existing commit dates span 22–23 Dec; five-day commit checklist is not yet met. Preserve genuine work/history and rerun the secret scan at submission. |
| SUB4–SUB5 | Submission requires GitHub URL, live URL and three-line description (600 characters); links lock at submission. | No deployment URL yet; public incognito access and uptime through 31 Jan must be verified. Dates as displayed in SPEC, including inconsistent five-day description. |
| SUB6 | README, architecture diagram/model/trade-offs, `.env.example`, test actor issuance instructions, AI log and API contract docs exist. | Final live feature status, exact deployed contracts, secret-history review and owner verification pending. |

Bonus B1–B3 were outside Task 8 scope. No official evaluator result or score is available. Task 7's independent PASS covered code, type checking, lint, build and 60 unit tests; independent real DB and live provider execution were unavailable. Codex restored the unavailable test database as a loopback-only native Windows PostgreSQL 15.20/PostGIS 3.5.3 instance, then passed 195/195 tests and published `7751387` with [successful CI](https://github.com/sarthak0065/tomato-live/actions/runs/51314058400). Task 8 was reviewed, published as `1e7d24c`, and [its full CI and Docker simulator passed](https://github.com/sarthak0065/tomato-live/actions/runs/51323397510).

## Task 9 bonus opportunity analysis

The original Core requirements/Bonus screenshot lists exactly three features. The evaluation checklist contains a single **+30** row for “Any bonus feature, working live”. No separate weights, thresholds, or exact bonus endpoint contracts are shown. The following acceptance evidence and effort estimates are project planning judgments, not additional evaluator requirements or awarded points.

| Rank | ID / exact requirement | Available competition points | Existing coverage / gap and proposed evidence | Complexity, estimated effort, dependencies and risk | Decision |
| ---: | --- | --- | --- | --- | --- |
| 1 | B3 — Rate limiting. | Shared +30 bonus row; no per-feature allocation | Existing evaluator seeding has 60/minute source limits, but protected routes and payment attempts previously had no general quota. Demonstrate real 429 responses, atomic cross-process enforcement, independent limits, reset, and preserved auth/payment/SSE and workload. | Low–medium, approximately 2–4 engineering hours; existing Fastify/JWT/PostgreSQL and a small migration. Main risk is throttling legitimate shared-IP/actor workloads; benchmark defaults and keep HOOK1 unchanged. Fully locally verifiable. | Implemented and remediated using D13; fresh-session re-review and live evaluation pending. |
| 2 | B2 — Surge-aware assignment. | Shared +30 bonus row; no per-feature allocation | Current durable dispatch uses radius, fresh location, capacity and nearest-first ordering. No surge signal or precedence is specified. A defensible implementation needs a clarified surge definition and a predictable changed assignment policy that preserves M4. | Medium–high, approximately 0.5–1 day after clarification; requires demand/supply semantics and a reviewed policy. Changes to ranking or radius could undermine mandatory evaluator behavior. Synthetic tests feasible only after policy clarification. | Deferred pending a compatible surge contract; no speculative ranking change. |
| 3 | B1 — Batch 2 orders on one route to one rider. | Shared +30 bonus row; no per-feature allocation | Existing capacity can support two orders but current orders lack a delivery destination and route-compatibility model. Evidence requires two compatible orders on a shared route with capacity, expiry, cancellation and assignment invariants. | High, approximately 1–2+ days after contract/design approval; destination data and route definition, offer/assignment coordination, capacity and event semantics. High regression risk for mandatory dispatch and ETA. Meaningful route verification currently blocked. | Deferred; existing simultaneous assignments do not demonstrate route batching. |

B3 gives a locally evidenced candidate for the shared bonus row. Its individual score cannot be estimated from the screenshot; potential aggregate remains up to +30 only if the evaluator confirms a live bonus. No bonus points have been awarded or officially verified. Fresh-session Codex review returned FAIL (1 Medium, 3 Low); owner authorized remediation. Antigravity is unavailable; the subsequent gate is a fresh-session Codex re-review, not independent cross-model verification.

Remediation regression passed 214/214 tests (69 unit, 145 real PostgreSQL/PostGIS integration), including a controlled stale quota row lock and two separate OS processes competing for one quota slot. A real default-limit loopback HTTP flood sent 1,200 unsigned callbacks in 1.456 s, received 120 HTTP 400 and 1,080 HTTP 429, then a signed payment from the same direct IP returned 200 and replay returned 409 with one persisted payment. Migration 004 passed fresh and reconstructed 001–003 upgrade checks, including moving the mixed legacy quota, preserving existing order/location/other quota data and successful readiness and idempotent rerun. Antigravity is unavailable and the remediated changes await fresh-session Codex re-review.

Task 9 local performance comparison (same 200 orders/100 riders, 120-second paced submissions, five-second pings, native Windows Node 22.24.0, PostgreSQL 15.20/PostGIS 3.5.3 and DB pool max 10):

| Run | Delivered / pings | Assignment p95 / max | Elapsed |
| --- | --- | --- | --- |
| Task 8 baseline | 200/200; 2,401 | 499.0 / 1,296.2 ms | 120.006 s |
| Initial B3 | 200/200; 2,401 | 639.7 / 4,759.1 ms | 120.536 s |
| Optimized B3 | 200/200; 2,401 | 542.6 / 1,555.3 ms | 119.972 s |
| Fresh-session Codex review | 200/200; 2,401 | 622.4 / 1,588.9 ms | 119.943 s |
| Remediation run 1 | 200/200; 2,501 | 591.3 / 1,018.1 ms | 123.552 s |
| Remediation run 2 | 200/200; 2,401 | 587.2 / 2,502.0 ms | 120.432 s |

All six runs observed zero duplicate assignments or capacity violations, and verified sampled SSE replay. The initial latency increase prompted the one-statement actor admission optimization and a real-database query-count regression test. Review remediation retains one-query admission, removes synchronous cleanup and adds bounded maintenance and an exact-negative JWT cache (D13). Both remediation p95 values were below the fresh review's 622.4 ms and above the optimized B3 and Task 8 baselines. Run 1 had an extra ping cycle and run 2 had a higher maximum. These observations do not establish a repeatable speedup or deployed latency guarantee. Both remediation runs reported zero cleanup errors, dispatch retries or database errors; post-run database counts confirmed 200 orders, payments and assignments, all delivered, no active/repeated assignments, no over-capacity riders and 100 positions. Live provider checks were skipped because credentials remain unavailable.

The second fresh-session Codex review confirmed the original screenshot wording and found two Medium and two Low defects. Final scoped remediation reproduced and resolved the signed replay quota and failed-authentication pool contention failures in real-DB integration tests. Final targeted Codex review (same-model) returned PASS: reviewed the transactional payment admission, distinct event/replay behavior, bounded separate abuse pool and regression assertions. Fresh focused 11/11 and complete 216/216 passed, including the original 200 cases, with type checking, lint and build passing. No release-blocking findings remained in the authorized review scope. Updated Docker CI, deployment and official evaluation remain pending.

## Deployment release checks

| Check | Evidence and release gate |
| --- | --- |
| Container | Dockerfile uses Node 22 Bookworm slim in build/runtime, `npm ci`, production-only dependencies and nonroot user. Compose pairs PostgreSQL 15/PostGIS 3.5 with migrations before app start. Docker executable unavailable locally; the CI production-image build, fresh migration, HTTP simulator and stop/restart step is syntax-verified. Runtime evidence is tracked in GitHub Actions for the reviewed Task 8 commit. |
| Database | Migrations 001/002 applied freshly and reran successfully against a dedicated native Windows PostgreSQL 15.20/PostGIS 3.5.3 database. WSL is no longer required. Existing upgrade/checksum behavior passed previously. Allocate durable storage and backups; verify fresh and upgrade migration on selected host. |
| Secrets and config | JWT and webhook secrets required; eval flag false by default and provider settings optional for startup. Inject unique JWT secret, evaluator-specified payment secret, DB URL and legitimate LLM credentials via hosting secret environment. No values belong in Git or logs. |
| Lifecycle | Worker starts with server, stops before pool termination; shutdown closes SSE connections before worker/pool. Compose now uses `exec` after migration so the Node server receives the container stop signal directly. The real HTTP integration test verifies authorized reads after API restart; compiled Windows API restarted after abrupt termination with all 200 delivered orders, 200 payments, 200 assignments and 100 positions preserved. Exercise graceful container shutdown in CI and actual host restart after deployment. |
| Connectivity | Public `/health`, `/ready`, `/docs` must respond over working HTTPS without logged-in browser session. Authenticated API routes continue to require tokens. |
| SSE proxy | `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, 15s heartbeats. Disable proxy buffering/compression of streams and set idle/read timeouts above heartbeat interval; validate frames and replay with live HTTPS. |
| Connections | Default DB pool max 10 per application process; Compose exposes `DB_POOL_MAX` for explicit configuration. Keep aggregate pool budgets within provider database limits. The successful 200-order compiled API run used the default 10-connection pool. Previous 100-stream workload used 16 connections in its separately configured test pool. Measure actual host connections and memory/CPU under load. |
| Persistence | Keep managed PostgreSQL/PostGIS storage or a durable volume across app redeployments. Verify committed order/job/events survive restart. |
| Logs | Structured redaction covers authorization, raw bodies and signed webhook headers; application logs should contain safe error codes only. Recheck actual host logs. |
| Hosting and cost | Owner selected local-only for now after discussing free/low-cost options. A continuously running app with background worker, persistent PostGIS database, HTTPS and streaming-capable proxy is required through displayed 31 Jan. Pricing/resource sizing and uptime must be confirmed when the owner authorizes a host. No resources provisioned or financial commitment made. |
| Live AI | Owner confirmed no provider credentials yet. Configure the three required variables with a supported function-calling model and use the bounded AI simulator check. Provider doubles are automated verification only. |

Local G2 HTTP run: Windows, Node 22.24.0, native PostgreSQL 15.20/PostGIS 3.5.3, one compiled production API/worker process, pool max 10. 200/200 created, assigned and delivered; 100 moving riders, 2,401 pings, p95 READY-to-accept 499.0 ms, max 1,296.2 ms, 120.006 s elapsed. Sampled SSE ordering and reconnect passed. Read-only DB checks before and after restart showed 200 orders/payments/assignments, all delivered, 100 riders and positions, zero active/repeated assignments and zero over-capacity riders. AI check skipped. These are local measurements; deployed performance remains unverified. Antigravity independently returned PASS WITH MINOR FINDINGS, zero code findings at every severity, and independently verified the full 200-test suite (64 unit, 136 real PostgreSQL/PostGIS integration cases). The owner authorized publication of local Task 8 work. Docker CI evidence is tracked in Actions; hosting/access, legitimate live provider and official evaluator verification remain pending.
