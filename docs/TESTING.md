# Testing

## Test layers

| Layer | Command | Scope |
| --- | --- | --- |
| Static analysis | `npm run lint` | ESLint rules and common implementation mistakes. |
| Type safety | `npm run typecheck` | TypeScript without emitting build files. |
| Unit | `npm run test:coverage` | Validation (including audio signatures), environment and kill-switch configuration, provider behavior, and PCM voice-sample preparation. |
| API integration | `npm run test:integration` | Real auth/app route handlers, owner isolation, and upload throttling against temporary isolated D1 and R2 resources. |
| Browser | `npm run test:e2e` | Public landing flow, account creation, account settings, guided recording UI, voice deletion, desktop primary journey, and mobile control smoke test in Chromium. |
| Production build | `npm run build` | Complete Vinext build and route compilation. |

## Isolation

Unit tests do not require network services. API integration tests create Miniflare runtimes with temporary D1 and R2 resources, apply the checked-in migrations, and destroy the runtimes afterward. Authentication coverage verifies password account creation, session cookies, repeat sign-in, Google OAuth authorization URL/scopes/callback creation, first-time Google user provisioning through a locally signed provider identity, safe OAuth error copy, profile updates, password rotation, and complete account/data deletion without contacting Google or the email provider. Recording coverage verifies owner isolation and cascading voice deletion across D1, R2, and the configured voice-provider boundary. The real provider flow is also covered by the manual release check in [Authentication](AUTHENTICATION.md), because CI must not hold an interactive Google account.

End-to-end preparation deletes only `.wrangler/e2e-state`, rebuilds the application, and reapplies migrations. Playwright starts the server with the deterministic mock voice provider. It never calls Cartesia and never reads a live provider key.

The normal local state in `.wrangler/state` is separate and is not reset by automated tests.

## Adding tests

- Put pure business-rule cases in `tests/unit`.
- Put full route/storage behavior in `tests/integration` using `tests/helpers/test-runtime.ts`.
- Extend `tests/e2e/primary-journey.spec.ts` only for high-value user-visible flows.
- Assert behavior and accessibility roles instead of implementation-specific CSS selectors where possible.
- Use synthetic audio in tests; do not commit personal voice recordings or credentials.

## Continuous integration

The CI workflow runs quality and browser jobs on pushes to `main` and on pull requests. Failed browser runs retain a Playwright report for seven days. The blocking npm audit covers production dependencies; Dependabot and dependency review cover development-tool updates without forcing incompatible toolchain downgrades. Dependency review rejects newly introduced dependencies with moderate-or-higher known vulnerabilities, and CodeQL scans JavaScript/TypeScript changes.

## Trust-and-safety coverage (Phase 1)

- **Unit:** consent phrase generation, watermark payloads, the block/warn/allow policy, the keyword baseline, the Claude classifier against a fake SDK client (request shape, structured output, refusal and truncation handling, no fallbacks for Haiku), the audio-ml client (Cloud Run ID-token minting and caching, error mapping) and the deterministic mock.
- **Integration** (`tests/integration/trust-safety.test.ts`): consent upgrade, single-use and expiring challenges, failed attempts storing nothing, attempt limits, consent bound to the checked recording, downgrade on sample replacement or deletion, deletion cascades for voice and account, watermarking on create and regenerate, fail-closed watermarking, the misuse gate (blocked requests call no provider and use no quota), warning acknowledgement, attested caps, and the public checker (no storage, rate limits, origin check).
- **E2E** (`tests/e2e/trust-safety.spec.ts`): consent upgrade in the studio, a blocked scam message, and checking a downloaded keepsake at `/verify`. CI uses the mock audio service and the keyword classifier; it never calls Anthropic or Cloud Run.
- **Python service** (`services/audio-ml`): `pytest` with fake model backends in CI, plus real-weight watermark and speaker tests inside the Docker image.
- **Skill scripts** (`skills/`): `python3 -m unittest discover -s skills/tests` checks the evaluation Skill's scripts and that they reproduce the published classifier accuracy. It needs only Python and runs in the `skills` workflow.
- **Evaluations** (`evals/`): consent calibration, watermark robustness and the classifier comparison are run manually and reported in [Phase 1 results](results/phase-1.md).
