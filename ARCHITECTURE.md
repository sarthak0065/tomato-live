# Tomato Live architecture

The service uses one Fastify deployable with separate HTTP, queue worker and SSE modules. API and worker may run as separate processes from the same Docker image.

```mermaid
flowchart LR
  C[Customers / restaurants / riders] --> UI[React dashboard]
  UI --> API[Fastify API + JWT + Zod]
  E[Evaluator] --> API
  P[Mock payment provider] --> API
  API --> DB[(PostgreSQL + PostGIS)]
  DB --> Q[Durable dispatch jobs]
  Q --> W[Concurrent dispatch worker loops]
  W --> DB
  DB --> EV[Committed tracking events]
  EV --> SSE[SSE polling gateway]
  SSE --> UI
  API --> AI[Support service + live LLM]
  AI --> T[Authorized read-only tools]
  T --> DB
```

## Data model

| Table | Key fields and constraints |
| --- | --- |
| `actors` | ID, role, authentication identity. |
| `riders` | Actor ID (PK/FK), positive integer capacity. Dedicated lockable row per rider. Active load is the count of active assignments; no stored load counter. |
| `rider_positions` | Rider ID (FK), PostGIS geography point, server last-seen time, optional client ordering metadata. One current row per rider with a spatial index. |
| `orders` | ID, customer ID, restaurant ID, total, status, payment state, paid event ID, nullable delivery_position geography point, timestamps and tracking sequence. |
| `order_idempotency` | Unique actor/key pair, request digest, order ID, response metadata. |
| `payment_events` | Unique provider event ID, order ID, verified timestamp and exact amount. Persist successful payment together with the order's paid marker. |
| `dispatch_jobs` | Job ID, unique logical key (dispatch order/attempt generation or expiry offer ID), kind (dispatch or offer expiry), order ID, optional offer ID, due time, lease token/expiry, attempts and state. |
| `offers` | Order ID, rider ID, offer ID, created/expires times and state. Partial unique index on order ID where state is PENDING. |
| `assignments` | Order ID, rider ID, active state, timestamps. Partial unique index on order ID where active; index active assignments by rider ID for capacity queries. |
| `tracking_events` | Order ID, per-order sequence, type, committed payload and timestamp. Unique (order ID, sequence). |

## Dispatch, leases and transaction rules (D3–D4)

The current schema uses a nullable restaurant `actors.pickup_position` geography point and persisted `dispatch_round` on offers and jobs (migration 002). HOOK1 seeds restaurant pickup points at its existing `near` coordinates. Existing restaurants without a pickup point need operator provisioning; their orders retry until an origin is available. Initial configurable `DISPATCH_RADIUS_METERS` is 5000. The radius, origin provisioning and HTTP response choices are provisional because the brief leaves them unspecified. Workers keep retryable jobs recoverable with bounded delays and log transaction failures; terminal orders and successful assignments close outstanding work.

- The READY state update and a dispatch job are committed together. The HTTP request never selects a rider.
- Workers poll due jobs (initially 250 ms) with `FOR UPDATE SKIP LOCKED`, set a lease token and expiry (initially 30 seconds), then commit the claim before obtaining domain locks. A worker that dies before executing leaves a reclaimable job. A handler locks domain rows first, then its job row, and checks the lease token and actual database time before work. Stale owners cannot complete a job. Job completion and domain effects commit together. Failed transactions roll back and retry with bounded exponential backoff (initially 1–30 seconds). Persist attempts, surface repeated failures, and keep retryable work recoverable. No in-memory timer is required.
- Use the same lock order for all writers at READ COMMITTED: rider rows in ascending ID order, then order rows in ascending ID order, then related offers/assignments, then job rows. Operations needing only an order may lock it alone. When a status update needs to release an assignment, discover the rider first, acquire rider then order, re-read state and retry if discovery changed. Never lock an order and subsequently seek a rider lock. For bulk operations use the same order.
- Worker finds candidate riders within the configured radius, with recent positions and free capacity, ordered by distance and stable ID. It locks the candidate rider and then order, rechecks current position/availability, capacity, READY state and absence of active assignment/pending offer. If eligibility changed, roll back and try another candidate. Concurrent jobs may issue offers for different orders to the same rider; an offer does not reserve capacity.
- Creating an offer establishes its deadline at database time + 30 seconds and inserts the unique scheduled expiry job in the same transaction. Expiry locks the order and offer, checks PENDING and actual database time, marks expired, and enqueues the next dispatch transactionally. Select the next eligible rider, excluding riders already tried in the current round. If none exists, delay and start a new round; an early or duplicate expiry job reschedules or no-ops according to persisted state.
- Acceptance locks rider then order and offer; rechecks rider identity, READY state, current PENDING offer, recent location, active assignment absence and active count < capacity. Use `clock_timestamp()` after locks and immediately before deciding expiry; `now()`/transaction-start time can be stale. At or after expires_at reject, even if the expiry worker has not run. On success insert active assignment and mark offer accepted atomically. Capacity exhaustion rejects and invalidates the pending offer and re-enqueues dispatch atomically. Successful assignment closes competing work; later jobs observe persisted terminal state. The expiry worker and acceptance serialize on the same order. Cancellation/delivery deactivate the assignment under rider then order locks, freeing capacity once. Cancellation also invalidates a pending offer and makes remaining jobs no-ops. Any retry observes existing outcomes.
- Partial unique indexes enforce one PENDING offer and one active assignment per order independently of worker count. The rider lock serializes every active assignment mutation for that rider; recompute active count inside the transaction after the lock. No redundant counter can drift.

## Route pairing and surge-aware dispatch (D14)

Dispatch selects from fresh riders in the existing radius and calculates actual active and unexpired pending commitments. A paid READY order with a destination may be paired with exactly one compatible commitment from the same restaurant, with destinations at most 300 m apart. The preferred candidate must be within 250 m of the nearest untried rider with a free slot and have room for both orders. Each order retains its own offer, 30-second acceptance deadline, assignment and tracking stream. During surge (unoffered/unassigned local READY demand exceeds remaining slots), the worker prefers greater uncommitted capacity within the same distance envelope. Otherwise the nearest rider with a free slot is preferred. Pending offers count toward dispatch availability and are rechecked after locking the selected rider; if multiple candidates have no slot, work retries. The single-candidate fallback retains the original offer-race behavior and acceptance enforces actual capacity. Migration 006 indexes the paid READY demand subset; no changes to evaluator paths or response shapes are required.

## Payment and order state (D7)

Verify HMAC-SHA256 against the exact raw bytes and header timestamp using constant-time comparison. Provisional freshness window is ±300 seconds against database/server time. Validate the event type, ID, order and finite exact money amount; compare using an exact decimal representation. Reject unknown orders, invalid signatures, stale timestamps and mismatched totals without changing payment or order state.

After verification, lock the order. Check its eligibility for payment and unpaid state, then insert the unique provider event ID and set the paid marker atomically. A duplicate event ID (including concurrent insertion or the same ID for another order) or a distinct event for an already-paid order returns provisional HTTP 409 Conflict with no repeated effect. Only one successful valid payment can commit for an order. The payment gate is enforced by every transition to ACCEPTED under the order lock. Payment itself records success; restaurant acceptance is the provisional separate authorized transition. Document the replay response and payment state assumptions in OpenAPI. Invalid signatures and stale timestamps fail before duplicate handling.

State transitions follow the screenshot path and provisional cancellation policy in D11 (customer before READY; restaurant/admin before PICKED_UP). Order creation locks the customer row before checking the actor-scoped idempotency key and inserting the order, initial tracking event and stored response in one transaction. Concurrent same-key retries return the original result and conflicting payloads are rejected. M1 connects the existing trusted resolver to JOSE JWT verification (HS256, required signature secret, issuer/audience, expiry and issuance claims). The adapter verifies the persisted actor role; order services recheck identity and ownership when applying their existing transitions. Missing or invalid credentials return 401 with a Bearer challenge. Authenticated local testing is complete; deployed evaluator compatibility verification remains pending.

## Location and evaluator actors (D2, D9)

Store current rider position through an upsert under the rider lock. Server receipt order is the default: process pings in serialized order, timestamp with server/database time, and document that arrival order cannot identify delayed client packets. Optional client sequence or timestamp metadata (proposed fields sequence and timestamp) may be validated and compared against the last accepted value of the same kind; ignore stale metadata-bearing updates without refreshing last-seen. If metadata is absent, always use receipt semantics; no metadata field is required. Mixing schemes or omitting metadata cannot establish client ordering across those packets. Queries exclude riders silent for 60 seconds using actual database time. Keep current positions bounded; measure spatial query plans and writes at 100 riders pinging every 5 seconds.

Enable `POST /api/eval/actors` only with `ENABLE_EVAL_ACTORS=true` on the evaluator deployment. No undocumented authentication header is required. Strictly validate exact request shape, integer counts (initial bounds 0–500 per role, at least one total, total ≤1000), valid near coordinates and positive integer rider capacity (initial bound 1–100). No role override or admin token creation. Apply a hook-only rate limit (initially 60 requests/minute per source IP, shared across API processes via a database-backed limit) and bounded transaction size; validate against evaluator workload and tune if needed. Use the connection address or trusted proxy configuration for the source IP. Expire old rate-limit records. Seeding is atomic: create role-scoped JWTs for customer, restaurant and rider actors, persist capacities and initialize rider points at or within 100 m of near with fresh database last-seen timestamps. Return exact hook fields from SPEC. Keep regular rider ping and order routes outside the seeding limit.

## API rate limiting (B3, D13)

Migrations 003–004 provide `api_rate_limits` with one row per scope and subject, a database-clock minute window, positive request count, and expiry index. A conditional upsert atomically admits an attempt across API processes. Background maintenance runs alongside dispatch polling, deleting up to 1,000 expired rows every ten seconds using `FOR UPDATE SKIP LOCKED`. A quota breach returns the common 429 `RATE_LIMITED` envelope and `Retry-After: 60`. Actor and failed-request accounting commits independently of domain transactions. A verified payment quota charge commits atomically with its payment event and paid marker after order eligibility and event uniqueness checks; replays cannot consume the new-payment quota. The payment lock order is order, unique event insert, then quota bucket. A quota rejection rolls back both event and payment effects.

The production authentication resolver matches verified JWT identity/role against persisted actors and admits that actor's bucket in one SQL statement across authenticated routes (default 1,200/minute). Failed authentication uses the direct source IP (120/minute) separately from actor admission. A bounded process-local negative token-fingerprint cache suppresses repeated permanent cryptographic/format failures, with 1,024 entries and 60-second expiry; new tokens are still verified, and no successful identity or time-dependent failure is cached. New eligible payments use a direct-IP quota (1,200/minute); webhook signature/decoding failures use a separate quota (120/minute). Failed authentication and webhook verification failures use a dedicated pool of at most two connections per process, a matching admission cap without a queue, a 250 ms lock timeout, 500 ms statement and connection timeouts and an 800 ms query timeout. These requests fail closed with 429 on contention, overload or accounting failure. The raw webhook body remains bounded to 1 MiB; parser-rejected unsupported content types and oversized requests are exempt from quota accounting. No raw token, signature or body is stored in limiter keys. `trustProxy: false` uses only the direct connection address; a future trusted-proxy configuration requires an explicit allowlist and review. HOOK1 keeps its existing 60/minute limit; health, readiness and OpenAPI are unmetered. A tracking stream consumes one request at connection or reconnect; periodic identity and order-scope checks continue without repeat quota writes. Defaults are tunable via environment variables. Fixed minute windows allow bursts across a boundary; no per-feature evaluator limit was specified.

## SSE and ETA (D5)

Use authenticated `GET /api/orders/:id/track`; check order ownership before any stream data and periodically revalidate authorization (close on token expiry or revoked access). Every writer affecting tracking appends events in the same transaction as its state mutation, while locking the order and incrementing its per-order sequence. For location updates, hold the rider lock, discover active orders, lock those orders in ascending ID order, update position and append each relevant event in the transaction. Assignment mutations use the same rider lock, so a ping racing an assignment cannot miss an already active order. An assignment event includes the latest committed rider position.

For a new stream, obtain a consistent snapshot and its high-water sequence in a single read-only REPEATABLE READ transaction, then send snapshot with that sequence as SSE ID. Poll committed rows for the order with sequence > cursor, ordered ascending (initially 500 ms, paginated). Advance the cursor only after successful send. Reconnect with Last-Event-ID and replay after that ID; use a new consistent snapshot if cursor is invalid or older than retained history. Keep events for the evaluation window initially; no global sequence or connection-local state is required. Order locks serialize sequence allocation and commits, preventing a later event from becoming visible before a lower sequence. A crash or disconnect may cause duplicate delivery; clients deduplicate by event ID. SSE heartbeats every 15 seconds, disable proxy buffering and close slow connections safely. Initial event types are snapshot, status, assignment and location; each data payload includes order_id, status, rider_id and location (lat/lng) when known, and eta_seconds (nullable). ETA uses distance and an explicitly documented initial speed estimate, refreshed on location/status events; null if insufficient data. Treat it as an estimate.

Polling sees commits across processes. LISTEN/NOTIFY can later wake the same poller if measurement justifies it; persisted events remain the delivery source.

Task 6 uses the documented 500 ms poll interval, 100-event pages, 15-second idle heartbeats and five-second write-drain timeout. Pre-close cancels and waits for streams. ETA is straight-line geography distance at an assumed 25 km/h, rounded up to seconds. READY orders target the restaurant pickup point; PICKED_UP orders target the stored delivery destination. Both require an assigned rider and a position less than 60 seconds old. DELIVERED is zero; other states, missing targets or stale locations return null. ETA is recorded with new committed events and recomputed for current snapshots. Historical events created before Task 6 remain immutable. Migration 005 adds nullable orders.delivery_position as a PostGIS geography point. The optional delivery_location request field participates in idempotency comparison when supplied. Legacy requests remain compatible.

## AI support and delay classification (D8)

Initial application contract for `POST /api/support/ask` is a JWT-authenticated JSON request `{"order_id":"<id>","question":"<text>"}`. Successful JSON response includes `order_id`, `answer`, `status`, `delay_reason`, and `eta_seconds` (nullable). Validate nonempty bounded question (initial maximum 1000 characters). Use customer ownership, assigned rider scope, restaurant order scope or admin operations scope; unknown or inaccessible orders use the common error envelope.

Offer read-only tool calls `get_order_context(order_id)` and `get_delay_reason(order_id)`. Each receives the authenticated identity from the server, independently verifies scope and binds order ID to the authorized request. Return structured order status, payment, assignment, rider last seen, ETA and timestamps; never expose unrelated records, tokens or arbitrary SQL. The LLM calls these tools for factual answers; verify required tool use and render status/ETA/classification directly from returned facts.

Classify observable delay factors deterministically in the following precedence: terminal order → NONE; unpaid → AWAITING_PAYMENT; PLACED/ACCEPTED → RESTAURANT_PENDING; READY without assignment → AWAITING_RIDER; active assignment with rider silent ≥60 seconds → RIDER_OFFLINE; otherwise → UNKNOWN. These codes indicate observed conditions, not proof that a delivery is late. Say when lateness or cause cannot be established; do not invent a deadline or status.

Configure a real tool-capable LLM through LLM_BASE_URL, LLM_MODEL and secret LLM_API_KEY, with validated configuration and bounded timeout. Actual tool calls and provider responses are required for an AI success response. Provider timeout, errors or missing required tool calls return a clear 503/502 common error response; an optional explicitly labeled factual fallback must never be recorded as successful AI execution. No provider credentials or raw sensitive tool payloads in logs. Test with mocks and separately demonstrate actual configured live calls.

Task 7 uses OpenAI-compatible Chat Completions function tools. Both tools must be invoked once for the exact authorized order; a coherent persisted snapshot is loaded on the first tool call and scope is checked independently at subsequent calls and before response. The model selects a strict JSON answer focus after receiving the tool results. The server renders status, payment, rider/location, ETA and delay explanations from the facts; it does not return arbitrary model prose. Tool calls accept only the bound order ID and provide no mutation or SQL capability. Maximum three model turns, two unique tools, 1024 completion tokens per turn, 64 KiB upstream body, 1000-character question and 8 KiB HTTP request. Per-process concurrent requests default to four, without an unbounded queue, and the overall provider deadline defaults to ten seconds and is configured to thirty seconds in the current production environment. Disconnect cancels work. Missing/invalid configuration, saturation, provider failures and timeout produce 503; malformed or unauthorized model tool requests, missing required calls and invalid focus output produce 502. Support uses destination-aware ETA when a delivery destination is available.

## Frontend architecture

React and TypeScript provide Overview, Orders, Tracking and AI Support views. Demo actor tokens and workspace state remain in browser memory. API calls use scoped JWT authentication. Tracking uses authenticated Fetch-based SSE with event validation, cursor replay, deduplication and bounded reconnect delays. Leaflet displays rider and destination coordinates using OpenStreetMap tiles. Payment signing remains outside the browser.

Vite builds into dist/frontend. Fastify serves the compiled dashboard and static assets from the same origin as the API. Development uses port 5173 with a proxy to port 3000.

## Worker concurrency

DISPATCH_WORKER_CONCURRENCY supports 1-8 asynchronous worker loops per process, defaulting to one. Workers share database-backed claims and transaction fences. Maintenance runs once per process. Shutdown waits for active worker operations.

The live four-worker benchmark delivered 300/300 orders without observed duplicate assignments or capacity violations, but took 584.286 seconds. Production concurrency was restored to one. The 120-second live target and sustained 50000-order daily capacity remain unverified.

## Deployment and trade-offs

- PostgreSQL/PostGIS avoids a second service. Measure spatial query latency, queue delay and event polling under the simulator before introducing more infrastructure.
- Leases and transaction fences provide crash recovery across processes. Deadlock retries and bounded backoff are required; worker must remain running.
- SSE polling introduces modest database read load, but makes delivery correctness independent of the API process.
- Docker and GitHub Actions provide reproducible deployment and database integration tests. Supply secrets through deployment configuration and keep worker, database and SSE accessible for the competition window.
