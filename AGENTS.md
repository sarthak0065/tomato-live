# Tomato Live engineering rules

Codex is the primary implementation agent. When review is required, a fresh-session Codex review examines the actual diff and runs verification; record it accurately as a same-model review. Antigravity is no longer available. The human owner approves architecture and verifies major changes. The competition screenshots are the authority; `docs/SPEC.md` transcribes them and separates open questions. Never present a proposed interface as an evaluator contract.

- Work from `docs/SPEC.md`; map each change and test to requirement IDs in `docs/TEST_MATRIX.md`. Keep `docs/PROGRESS.md` current and record architecture changes in `docs/DECISIONS.md` before implementation.
- Preserve exact required paths, methods, headers, event fields, and test hooks. Prefer compatibility over stylistic API changes. Mandatory items must work on the live deployment.
- Prioritize concurrency safety, authorization, transactional consistency, idempotency, security, and clear failure recovery. Use the smallest design that proves these properties.
- Use strict TypeScript, Fastify, PostgreSQL/PostGIS, a durable PostgreSQL dispatch queue, JWT, SSE, Zod, Vitest, Docker, GitHub Actions, OpenAPI, and authorized AI tool calls as the proposed stack, subject to owner approval and evaluator compatibility.
- Write focused tests for state transitions, races, retries, expiry, signatures, access control, and deployed contracts. Verify claims with fresh results. Review generated code and explain each major component to the owner.
- Use relevant Superpowers skills for planning, implementation, debugging, testing and verification; Serena for semantic code navigation, symbol lookup and reference discovery; Context Mode for large file processing, logs, indexing and selective retrieval when available; and RTK for concise terminal output. Use tools only when a simpler operation is insufficient. Read narrowly and avoid repeated agent workflows or unrelated refactoring.
- When RTK is available, explicitly prefix supported commands with `rtk` (e.g. `rtk git status`, `rtk git diff`, `rtk git log`, `rtk ls`, `rtk rg`, `rtk npm test`); do not rely solely on hooks. Avoid double wrapping. Check compatibility as needed. Use raw commands if RTK is unavailable, unsupported, or exact unfiltered debugging/verification output is required. Preserve failing tests, errors and security-relevant evidence.
- Implementation and review follow this policy. Existing project requirements and engineering invariants take precedence. Token optimization must preserve correctness, complete diagnostics and test coverage.
- Never commit credentials, webhook secrets, tokens, or evaluation secrets. Keep `.env.example` free of values. Do not log raw authorization headers or webhook secrets.
- Keep AI work and human verification accurate in `docs/AI_USAGE.md`. Do not claim tests, deployment, review, or owner understanding without evidence.

Read `docs/PROGRESS.md` for the current stage and next authorized action.

## Automated Git Workflow

After every completed implementation task:

1. Run relevant tests, type checking and linting.
2. Verify the implementation against its acceptance criteria.
3. Inspect Git status and diffs.
4. Check changed files for credentials, secrets, environment files and unrelated changes.
5. Update relevant project documentation, progress records and AI usage logs.
6. Stage only files belonging to the completed task.
7. Create a descriptive conventional commit.
8. Automatically push the commit to the configured GitHub origin.
9. Verify the push succeeded.

Use appropriate commit prefixes: feat, fix, test, docs, refactor, chore, ci.

Create separate, meaningful commits for logically distinct completed tasks.

Never:

- Fabricate or backdate commit history.
- Commit credentials, secrets or private environment files.
- Force-push or rewrite existing commit history.
- Commit failing or incomplete implementations as completed features.
- Stage unrelated user changes.
- Push to an unrelated repository.

If verification fails, fix the problem before committing. If GitHub authentication, a merge conflict or a security issue blocks the push, stop and notify me.

When a task requires review, wait for the fresh-session Codex review verdict and resolve blocking findings before committing. Keep historical Antigravity verification records accurate; do not claim cross-model review for Codex review.

You have standing authorization to create and push ordinary verified project commits without requesting approval each time.

Report the commit hash, commit message, verification results and push status in each task completion report.

These rules supersede previous instructions requiring my separate approval for ordinary commits and pushes.
