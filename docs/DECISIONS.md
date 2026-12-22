# Architectural decisions

The decision records pair the reviewed design with the relevant screenshot requirements and alternatives. Exact evaluator contracts remain in SPEC.md; operational details are in ../ARCHITECTURE.md.

| ID | Decision and verification basis | Alternatives and trade-offs |
| --- | --- | --- |
| D1 | One Fastify deployable with HTTP, worker and SSE modules; separate processes if needed (O2). | Separate services add deployment and transaction complexity. |
| D2 | PostgreSQL/PostGIS current positions, 60-second offline cutoff, receipt-order default and optional metadata (M3). | Redis GEO adds a service. Client ordering cannot be inferred from missing metadata. Full ping history adds writes. |
| D3 | Durable due-time dispatch/expiry jobs, transactional scheduling, SKIP LOCKED claims, fenced leases, retry/backoff and recovery (O2, M4). | In-memory timers lose deadlines on restart. External brokers increase service count and coordination cost. |
| D4 | Dedicated riders row and capacity, derive active load under rider lock; partial unique pending offer and active assignment indexes. Rider→order→related rows→job lock order, actual database clock after locks (M4). | Counter duplicates assignment state. Application mutexes cannot protect multiple processes. Transaction-start clock is unsafe after lock waits. |
| D5 | SSE with snapshot/watermark, per-order sequence and committed-event polling with reconnect and heartbeat (API6, M5). | LISTEN/NOTIFY adds a wakeup mechanism and cannot replace persisted replay. WebSocket is allowed but unnecessary for one-way streams. |
| D6 | JWT roles, Zod and one error envelope; define schema and login path in OpenAPI (M1). | Framework defaults may be inconsistent. |
| D7 | Raw-body HMAC, timestamp window ±300s, unique event ID and atomic unpaid→paid guard. Valid duplicate event or already-paid order gets provisional 409. Pay first; restaurant ACCEPTED transition follows (HOOK3, M6). | A 2xx replay no-op is common for retry-friendly webhooks, but the checklist says replayed webhooks rejected. 409 is a provisional interpretation; no response codes or clock tolerance are provided. Non-2xx retries have no effect on state. |
| D8 | Initial support JSON contract, caller-scoped tools, deterministic reason codes, actual tool-capable provider calls and explicit errors on failure (API7, M7). | Free-form SQL and model-only inference weaken authorization and grounding. Mock/fallback output cannot prove live AI support. |
| D9 | Flagged evaluator route with no extra auth header, strict bounded counts/capacity, role whitelist, hook-specific rate limit, atomic fresh near-position seeding (HOOK1, M1, M3). | Extra auth breaks the published hook. Unlimited public seeding risks abuse. Initial bounds and rate limit are tunable against actual evaluator traffic; the brief provides no values. |
| D10 | Complete mandatory live checks before optional bonuses (B1–B3). | Batching and surge change core dispatch logic. Hook protection alone is engineering/security work; evaluate bonus rate limiting separately. |
| D11 | Task 2 provisional contract (API1, API2, API5, M2): customer creates with `restaurant_id` and `total`; response contains `id`, `status`, `total`. Same customer/key plus canonical payload returns stored 201; conflict returns 409. Serialize creation with the customer row lock and keep the unique actor/key constraint. Restaurant owns acceptance/ready transitions, active assigned rider owns pickup/delivery, customer may cancel PLACED/ACCEPTED, restaurant or admin may cancel before pickup. Admin can read all orders and cancel but cannot bypass ownership transitions or payment gate. | The screenshots leave payloads, codes and cancellation policy unspecified. A per-customer row lock also serializes distinct keys for that customer, simplifying concurrent absent-key creation. Cancellation preserves paid facts; refunds are unspecified. These choices may need revision if the evaluator discloses a different contract. |

## Review findings

| Finding | Disposition | Evidence / rationale |
| --- | --- | --- |
| 1. Rider capacity row | Verified and resolved | M4 requires capacity isolation; previous architecture referenced a rider capacity row without defining one. D4 defines it and derives load from assignments. |
| 2. Offer, assignment and durable expiry | Verified and resolved | M4 and the walkthrough require concurrency and 30-second expiry; O2 requires queue dispatch. Previous design lacked pending uniqueness, lease fencing, and a defined clock/lock protocol. D3–D4 address them. |
| 3. Atomic payment/replay | Verified and resolved | HOOK3 and M6 require signature and idempotency; rubric says replayed webhooks rejected. Unique event IDs alone do not prevent multiple IDs paying one order. D7 fixes that; HTTP 409, timestamp tolerance and separate acceptance remain documented assumptions. |
| 4. Evaluator actor contract/security | Verified and resolved | HOOK1 specifies flag and three roles without extra auth. D9 preserves shape, denies admin creation, validates bounds, and limits seeding only. |
| 5. Seed fresh nearby positions | Verified and resolved | HOOK1 takes near and rider_capacity; M3–M4 require eligible rider positions and capacity. D9 supplies initial position and capacity semantics; exact distance was unspecified. |
| 6. Cross-process SSE | Verified and resolved | M5 requires live events and ETA. Previous architecture lacked a reliable initial snapshot and replay ordering. D5 establishes both and avoids premature notification infrastructure. |
| 7. Location ordering | Verified and resolved | M3 does not specify client ordering fields. The previous stale-ping guarantee was unsupported. D2 defines receipt order plus optional metadata. |
| 8. AI support | Verified and resolved | M7 requires actual tool calls and delay classification. D8 defines the local contract and tool/provider failure semantics; no exact tool names were provided in screenshot. |
| 9. Verification expansion | Verified and resolved | M3–M7, G1 and rubric justify the specified scenarios; TEST_MATRIX.md expands concrete assertions. |
| 10. Governance | Verified and resolved | AGENTS.md owns workflow; PROGRESS.md owns stage and status. Redundant review gate language is removed from other documents. |

## Remaining contract uncertainties

See SPEC.md open questions. Organizer confirmation would settle exact HTTP replay code, cancellation transitions, order/status/location payloads, auth issuance, dispatch radius, evaluator workload bounds, tracking event schema, ETA model and AI tool names. D11 records the initial order contract and cancellation policy subject to compatibility evidence. Hosting and actual LLM model/provider configuration remain implementation decisions.
