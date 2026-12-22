# Tomato Live engineering rules

Codex is the primary implementation agent. Antigravity independently reviews and verifies. The human owner approves architecture and verifies major changes. The competition screenshots are the authority; `docs/SPEC.md` transcribes them and separates open questions. Never present a proposed interface as an evaluator contract.

- Work from `docs/SPEC.md`; map each change and test to requirement IDs in `docs/TEST_MATRIX.md`. Keep `docs/PROGRESS.md` current and record architecture changes in `docs/DECISIONS.md` before implementation.
- Preserve exact required paths, methods, headers, event fields, and test hooks. Prefer compatibility over stylistic API changes. Mandatory items must work on the live deployment.
- Prioritize concurrency safety, authorization, transactional consistency, idempotency, security, and clear failure recovery. Use the smallest design that proves these properties.
- Use strict TypeScript, Fastify, PostgreSQL/PostGIS, a durable PostgreSQL dispatch queue, JWT, SSE, Zod, Vitest, Docker, GitHub Actions, OpenAPI, and authorized AI tool calls as the proposed stack, subject to owner approval and evaluator compatibility.
- Write focused tests for state transitions, races, retries, expiry, signatures, access control, and deployed contracts. Verify claims with fresh results. Review generated code and explain each major component to the owner.
- Use Superpowers for planning and verification, RTK for concise terminal output, Context Mode for large outputs, and Serena for semantic code navigation when useful. Read narrowly and avoid repeated agent workflows or unrelated refactoring.
- Never commit credentials, webhook secrets, tokens, or evaluation secrets. Keep `.env.example` free of values. Do not log raw authorization headers or webhook secrets.
- Keep AI work and human verification accurate in `docs/AI_USAGE.md`. Do not claim tests, deployment, review, or owner understanding without evidence.

Read `docs/PROGRESS.md` for the current stage and next authorized action.
