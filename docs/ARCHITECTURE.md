# Architecture

## System overview

WithYou is a TypeScript web application built with React, the Next.js App Router API surface, Vinext, and Cloudflare's local/deployment runtime.

```text
Browser
  |  account UI, session cookie, uploads, playback, delivery controls
  v
Route handlers
  |  session identity, origin, validation, ownership, rate limits
  +--------------------+
  |                    |
  v                    v
Cloudflare D1       Cloudflare R2
metadata            private audio bytes
  |
  v
VoiceProvider interface              AudioMlClient interface              MessageClassifier
  +-- Cartesia adapter (live)          +-- Cloud Run client (IAM ID token)  +-- Claude (Anthropic API)
  +-- deterministic mock (test/demo)   +-- deterministic mock (test/demo)   +-- keyword baseline / fallback
                                              |
                                              v
                                       services/audio-ml (FastAPI on Cloud Run)
                                       faster-whisper · ECAPA · AudioSeal
```

Phase 1 trust-and-safety components are described in [Safety](SAFETY.md) and ADRs [0002](decisions/0002-python-inference-service.md), [0003](decisions/0003-two-consent-tiers.md) and [0004](decisions/0004-audioseal-watermarking.md).

The production topology uses one Cloudflare Worker, a D1 database for application and authentication metadata, and a private R2 bucket for audio objects. The deployed portfolio application is available at `https://withyou.sanjana-nagwekar.workers.dev`; secrets remain encrypted Worker configuration and are not stored in the repository.

## Boundaries and responsibilities

Application source is grouped under `src/`; tests, migrations, documentation, benchmark artifacts, and operational scripts remain separate at the repository root.

- `src/app/page.tsx` is the public product landing page and adapts its primary action for signed-in visitors.
- `src/app/research/page.tsx` publishes the privacy-safe voice-model evaluation, product decision, and future-reviewer recruitment path.
- `src/app/studio/page.tsx` is the authenticated server boundary for the private library.
- `src/app/studio.tsx` owns the voice-profile experience, separates original recordings from generated keepsakes, and calls server routes.
- `src/app/sign-in/**`, `src/app/reset-password/**`, and the authentication form components own account creation, sign-in, verification, and recovery UI.
- `src/app/account/**` and `src/components/account-settings.tsx` own profile, password, session, and account-deletion controls.
- `src/app/api/auth/**` exposes the email/password and Google OAuth endpoints.
- `src/app/api/**` implements library, audio, voice-sample, recording-bank, generation, update, and delete operations.
- `src/app/review/[token]` and `src/app/api/review/**` provide a no-account, provider-blinded listening study backed by opaque invite tokens.
- `src/app/auth.ts` resolves server-validated Better Auth sessions and maps them to app owners.
- `src/lib/auth.ts` configures Better Auth against D1, including Google OAuth, email lifecycle hooks, session policy, token encryption, and rate limits.
- `src/lib/account.ts` reads linked identity methods and removes all owner-scoped metadata and R2 objects during account deletion.
- `src/lib/email.ts` sends verification and recovery messages without exposing the email provider credential to the browser.
- `src/lib/server.ts` enforces authentication, same-origin writes, and storage availability.
- `src/lib/validation.ts` contains reusable input and business-rule validation, including declared-type and byte-signature checks for uploaded audio.
- `src/lib/request-limits.ts` applies privacy-preserving upload throttles keyed by a one-way owner and network fingerprint.
- `src/lib/voice-generation.ts` coordinates cloning/generation, locks, quotas, D1 writes, and R2 objects.
- `src/lib/providers/**` isolates the speech provider behind a small interface. `audio-ml.ts` / `audio-ml-client.ts` call the inference service; `google-auth.ts` signs service-account JWTs for both Google access tokens (Translation) and Cloud Run ID tokens (audio-ml).
- `src/lib/consent.ts` and `src/app/api/voices/[id]/consent/**` issue single-use consent phrases and verify recordings of them (ADR 0003).
- `src/lib/safety/**` classifies keepsake messages (Claude with structured output; keyword baseline as fallback) and maps classifications to block, warn or allow.
- `src/lib/provenance.ts` watermarks keepsakes before storage; `src/app/verify` and `src/app/api/provenance/detect` are the public, no-account provenance checker.
- `services/audio-ml/` is the Python inference service (ADR 0002); `evals/` holds the consent, watermark and safety evaluations.
- `src/db/schema.ts` defines D1 metadata tables; `drizzle/**` contains ordered migrations.

## Data model

- `user`, `session`, `account`, and `verification`: account identities, password hashes/OAuth links, and expiring sessions or one-time challenges.
- `authRateLimit`: database-backed request counters for authentication abuse protection.
- `voices`: owner-scoped profiles, consent timestamp, consent tier (`attested` or `verified`), verification time and scores, the original recording consent was verified against (`consent_reference_recording_id`), the private consent-evidence object key, the recording the provider clone was made from (`clone_recording_id`), and the optional provider voice ID.
- `consent_challenges`: single-use consent phrases with a 10-minute expiry; consumed atomically by verification.
- `consent_attempts`: verification outcomes (pass/fail, transcript and speaker scores, reason codes, model versions). No audio and no transcript.
- `voice_variants`: owner-scoped, language-localized provider voice IDs derived from a profile's original clone.
- `recordings`: owner-scoped original or generated audio metadata, source and translated text provenance, language, delivery settings, and for generated keepsakes the watermark payload, watermark model version and post-embedding detection score.
- `safety_events`: one row per classified generation request: action, category, confidence, rationale code, classifier, model, latency and input length. Never the message text.
- `generation_locks`: short-lived, per-voice concurrency protection.
- `generation_events`: successful generation history used for daily quotas and auditing.
- `generation_runs`: privacy-safe generation telemetry with provider/model identity, stage latency (including watermarking), output size, status, and coarse error category. It intentionally excludes message text and raw errors.
- `benchmark_runs`, `benchmark_cases`, and `benchmark_outputs`: reproducible experiment configuration, anonymized speaker/prompt cases, and paired model outputs.
- `benchmark_scores` and `benchmark_ratings`: versioned automated metrics and blind human listening-test observations.
- `benchmark_review_surveys`, `benchmark_review_invites`, `benchmark_review_items`, and `benchmark_review_responses`: private study lifecycle, hashed invite access, reviewer-specific counterbalancing, and resumable A/B choices.
- `request_limits`: expiring counters for authenticated recording-upload abuse protection; raw network addresses are never stored.

Audio bytes are never stored in D1. Each recording points to a private R2 object key. API handlers verify ownership before returning or changing metadata and objects.

Deleting a voice is an owner-checked cascading application operation: it removes the remote provider clone first, deletes every associated R2 object (including consent evidence), then removes generation locks, events, consent challenges and attempts, safety events, recordings, and the voice row from D1. Account deletion covers the same tables. Replacing or deleting the recording that consent was verified against downgrades the voice to attested and deletes the consent evidence. A provider failure stops the local deletion so the application retains the identifier needed to retry remote cleanup.

## Trust and privacy model

Email/password credentials use the authentication library's password hashing and are never stored in plaintext. Google access, refresh, and ID tokens are encrypted at rest with AES-256-GCM; a migration removes legacy plaintext provider tokens. Verification identifiers are hashed. Sessions expire after seven days, refresh at most daily, and use HTTP-only, same-site cookies that become secure-only in production. Sensitive operations require a session created within the last 15 minutes unless the user confirms their password. Google OAuth is enabled only when both provider credentials are present; its implicit signup path creates a D1 user and provider account for a first-time identity. Same-email linking requires verified identities and different-email linking is disabled. Production also requires a high-entropy authentication secret and an explicit public base URL.

Reference recordings and requested text are sent to the configured speech provider when generating. Keepsake text is sent to Anthropic for safety screening. Voice samples, consent recordings and generated audio are sent to the audio-ml service on Cloud Run, which is reachable only with a Google-signed ID token for an account holding `roles/run.invoker`, analyses audio in memory, and logs only request IDs, routes, sizes, durations and outcome categories. For multilingual keepsakes, the English source message is sent to Google Cloud Translation and the result is sent directly to the speech provider. Provider credentials stay server-side. Mock modes require separate explicit opt-ins so an accidental environment-value change cannot silently enable either one. Production password registration is disabled unless verified email delivery is configured; Google remains the public pilot's account-creation path while existing password users retain access.

Benchmark reviewers receive separate high-entropy links instead of accounts. D1 stores only each token's SHA-256 digest; raw links stay in the Git-ignored private benchmark directory. Review item rows retain the provider mapping for scoring, while the public API returns only anonymous A/B slots. Every audio request revalidates both the invite and item before streaming a private R2 object, and review responses use no-store, no-index, and no-referrer controls.

The guided recorder uses the Web Audio API only inside the browser to measure microphone energy. Its adaptive noise threshold and faster pacing model are an activity-based guide rather than semantic transcription. After capture, the client mixes the signal to mono, trims leading and trailing silence, applies bounded level normalization and short edge fades, and encodes a 16-bit PCM WAV. It does not transcribe the prompt or send live microphone data to a speech-recognition service. Prepared bytes are uploaded only when the user explicitly saves the form.

## Request lifecycle

1. The server validates the session cookie, resolves the account owner, and rejects unauthenticated access.
2. Write routes reject cross-origin browser requests.
3. Shared validators constrain text, consent, and delivery settings; recording routes also confirm that uploaded bytes match a permitted audio container or codec signature and enforce a rolling upload limit.
4. Database queries include the owner boundary.
5. Generation fails fast if the voice provider or the watermarking service is not configured.
6. Generation checks the operator kill switch plus global and per-owner rolling quotas, and for attested voices the per-voice daily cap.
7. The message classifier screens the English source text. A block returns 422 and a warning returns 409 (the user may resend with an acknowledgement); both are recorded in `safety_events`, and neither takes the lock, translates, clones, synthesizes or consumes quota.
8. For a multilingual request, the server translates the source text before any audio request is made.
9. The server acquires a per-voice lock and resolves or creates the clone (from the consent-bound recording for verified voices) and the language-specific localized voice using the language's verified Cartesia accent ID.
10. The provider returns WAV bytes; the inference service watermarks them and reports the detection score on the stored bytes. Nothing is stored if marking fails. The watermarked WAV is stored in R2 before metadata is committed to D1.
11. Updates regenerate the same logical keepsake with its language-specific voice, watermark it with a new payload, and replace its audio object.
12. Each provider pipeline attempt updates a `generation_runs` record. The final D1 success update is committed in the same batch as the keepsake metadata and quota event; failures retain only a coarse category.

## Near-term extension points

Billing and asynchronous generation should enter through explicit adapters/services. Translation already follows this pattern through a provider boundary. The benchmark foundation reuses the voice-provider boundary and operational telemetry while keeping experiments isolated from product records. See [Voice-model benchmarking](BENCHMARKING.md) and [ADR 0001](decisions/0001-benchmark-data-model.md).
