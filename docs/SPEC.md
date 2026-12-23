# Tomato Live competition specification

Source: the five competition screenshots supplied by the owner on 22 Dec 2026. Text marked **Exact screenshot requirement** is transcribed or closely restated from those images. An ID groups a requirement for planning and testing; the competition only names M1–M7 and G1–G2. **Open questions** are not requirements.

## Goal and operating context

| ID | Exact screenshot requirement |
| --- | --- |
| O1 | Tomato does 50,000 orders a day in one city. When food is ready, the nearest free rider must be assigned within seconds. No order may go to two riders; no rider may take more than they can carry; customers see live rider movement and an ETA. Build the backend. A frontend is optional; the API is what is tested. |
| O2 | Architecture expected: Order API, async dispatch worker driven by a queue (**never inside the HTTP request**), rider location ingestion (pings every 5 seconds), realtime gateway (WebSocket or SSE). One deployable with clear modules is fine. |

## Required API contract and evaluator hooks

The screenshot supplies method and path for the normal endpoints but not their complete JSON schemas, response codes, auth token issuance mechanism, or error body. Do not infer those as exact contracts.

| ID | Exact screenshot requirement |
| --- | --- |
| API1 | `POST /api/orders` with an `Idempotency-Key` header. |
| API2 | `POST /api/orders/:id/status`. |
| API3 | `POST /api/riders/:id/location`. |
| API4 | `POST /api/riders/:id/offers/:offerId/accept`. |
| API5 | `GET /api/orders/:id`. Order JSON includes `id`, `status`, and `total`. |
| API6 | `GET /api/orders/:id/track` as SSE **or** a WebSocket channel documented in `README.md`. OpenAPI docs at `/docs`. |
| HOOK1 | `POST /api/eval/actors` with `{"riders": n, "restaurants": n, "customers": n, "near": {"lat", "lng"}, "rider_capacity": 2}` returns `{"riders": [{"id", "token", "capacity"}], "restaurants": [{"id", "token"}], "customers": [{"id", "token"}]}`. Enable it with an env flag on the deployment. Preserve path and field names exactly. |
| HOOK2 | `GET /api/riders/:id/offers` returns `{"offers": [{"offer_id", "order_id"}]}` for that rider. Preserve path and field names exactly. |
| HOOK3 | Payment webhook at `POST /api/payments/webhook`; body `{"id", "type": "payment.succeeded", "data": {"order_id", "amount"}}`; header `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. The screenshot provides a specific evaluator webhook secret to set on the deployment so tests can sign events. Its literal value is intentionally omitted here under the owner's no-secrets-in-repo instruction; retrieve it from screenshot #2 and inject it into deployment configuration, never commit it. |
| API7 | `POST /api/support/ask` answers “where is my order?” and “why is it late?” from real order data through tool calls. |

## Core requirements

| ID | Exact screenshot requirement |
| --- | --- |
| M1 | Auth and roles: customer, restaurant, rider, admin (JWT), input validation, one consistent error format. |
| M2 | Order state machine: only legal transitions (`PLACED` → `ACCEPTED` → `READY` → `PICKED_UP` → `DELIVERED`, with cancellation rules). Idempotent order creation. |
| M3 | Rider locations: high-frequency pings stored efficiently (Redis GEO, PostGIS or similar). Riders silent for 60 seconds go offline. |
| M4 | Dispatch: when an order is `READY`, offer it to the nearest available rider in a radius. Accept within 30 seconds or it moves to the next rider. Safe under parallel dispatch: never two riders for one order, never more than capacity for one rider. |
| M5 | Live tracking: customers subscribe to their order and receive rider location and status in real time, with an ETA that updates. |
| M6 | Payments: mock provider sends a signed webhook. Verify signature, process idempotently, and only accept the order after payment succeeds. |
| M7 | AI support: `POST /api/support/ask` answers “where is my order?” and “why is it late?” from real order data through tool calls, never inventing a status. Also classify delay reasons for ops. |

## Good to have and bonus

| ID | Exact screenshot requirement |
| --- | --- |
| G1 | Integration tests for dispatch races. |
| G2 | Simulator script creating 200 orders and 100 moving riders. |
| B1 | Batch 2 orders on one route to one rider. |
| B2 | Surge-aware assignment. |
| B3 | Rate limiting. |

## Evaluation rubric

The base rows total **100 points**; bonus is **up to 30 additional points**. Mandatory items count only if they work on the live link; requirements are marked step by step.

| Area | Evaluator looks for | Points | IDs |
| --- | --- | ---: | --- |
| API design and auth | Roles, validation, errors, docs | 10 | M1, API1–API7 |
| State machine and idempotency | Illegal transitions rejected, no duplicate orders | 15 | M2, API1, API2 |
| Location store | Efficient writes, nearest-rider queries, offline detection | 10 | M3, API3 |
| Dispatch under concurrency | Simulator: 100 riders, 300 orders in 2 minutes, zero double assignment | 20 | M4, API4, HOOK2 |
| Realtime tracking and ETA | Events arrive, ETA sensible | 15 | M5, API6 |
| Payment webhook | Forged and replayed webhooks rejected | 10 | M6, HOOK3 |
| AI support | Grounded answers, no invented status | 10 | M7, API7 |
| Engineering | Tests, deployment, docs | 10 | O2, SUB1–SUB6 |
| Bonus | Any bonus feature working live | +30 | B1–B3 |

The walkthrough explicitly asks how double assignment is prevented, what happens when a rider accepts after timeout, and how location writes scale.

## Round and submission

| ID | Exact screenshot requirement |
| --- | --- |
| SUB1 | Solo, 5 days; 21 Dec, 12 AM to 27 Dec, 11:59 PM IST. No teams. Any stack and any AI tool are allowed, but the builder must understand every line shipped. |
| SUB2 | Scoring is 50% project and 50% walkthrough. Evaluators test the live link, then hold a 20-minute AI walkthrough of the code, ranked with the builder's level. |
| SUB3 | GitHub repository must be public and created after the brief unlocks. Submission form says after 21 Dec, 12 AM; its checklist says commits across the 5 days. |
| SUB4 | Submit a GitHub repository link, a live working-solution link, and “What you built” in 3 lines (form limit shown as 600 characters). Links lock once submitted. |
| SUB5 | Live link must work without the builder, in an incognito window, and stay up until 31 Jan. |
| SUB6 | Before submission checklist: no secrets in repo or history; `README.md` includes setup, `.env.example`, test logins, feature status, AI usage log; `ARCHITECTURE.md` includes diagram, data model, trade-offs; required endpoints and tool names are kept exactly. The form asks the builder to affirm public repo, both docs, self-built work, and understanding of every line. |

## Open questions and potential tensions

These must be settled during implementation planning or with evaluator clarification. They are **not** additional contract fields.

1. `POST /api/orders` request body, response body/status, ownership checks, and the exact moment at which a paid order becomes `ACCEPTED` are unspecified. The payment gate and the pictured state path need a precise interpretation.
2. Auth issuance/login path and whether the evaluator uses `HOOK1` tokens for every role are unspecified. The actor seeding decision is in D9.
3. Status update payload, cancellation states/rules, actor permissions, and whether payment can arrive before/after creation are unspecified.
4. Location payload, coordinate validation, radius, nearest-rider distance metric, tie-breaks, and the initial location of seeded actors are unspecified. See D2 and D9 for chosen location assumptions.
5. Offer visibility, 30-second clock origin, rider acceptance response, and exhausted-rider behavior are unspecified.
6. Tracking event names/payload, ETA method, reconnect/replay, and AI request/response schema and required tool names are unspecified. Screenshot only says to keep tool names exactly but provides no AI tool names. D5 and D8 define initial tracking and AI interfaces, pending any evaluator clarification. Recheck of screenshots 2–4 during Task 6 review confirms O1/M5 require a live updating ETA and the rubric expects a sensible ETA, but the brief does not provide a delivery-destination field or explicitly specify post-pickup ETA semantics. The D5 pickup-leg estimate and null delivery-leg ETA leave evaluator coverage of post-pickup estimation unresolved.
7. Webhook timestamp tolerance, treatment of duplicate event IDs versus duplicate order payments, and amount validation are unspecified. Evaluator says replayed webhooks rejected; M6 says processed idempotently. D7 provisionally chooses HTTP 409 for valid replay or an already-paid order, with no second payment effect. The evaluator does not specify response codes.
8. Screenshot dates omit a year. The captured page appeared in Dec 2026, but this document preserves displayed dates rather than asserting a submission year or deadline validity.
9. The round card says “Solo, 5 days” while displaying a window from 21 Dec, 12 AM through 27 Dec, 11:59 PM IST (seven calendar dates); the submission checklist also asks for commits across 5 days. Preserve both statements and seek organizer clarification rather than silently resolving the mismatch.
