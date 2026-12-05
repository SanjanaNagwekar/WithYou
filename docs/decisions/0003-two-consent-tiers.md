# ADR 0003: Two consent tiers — attested by default, verified by spoken phrase

- Status: accepted
- Date: 2026-12-03

## Context

Until now every voice profile rested on one checkbox: the user confirms they have "permission or the appropriate authority" to preserve the voice. That wording is deliberate — WithYou preserves the voices of people who may no longer be able to consent live (a parent with dementia, a grandparent who has died, whose recordings a family member holds). Removing that path would remove the product's core use case. But a checkbox alone cannot distinguish a family keepsake from cloning a stranger's voice from a public video.

## Decision

Every voice has a `consent_tier`:

- **`attested`** (default, and every existing voice): the current authority attestation. Attested voices have a stricter per-voice daily generation cap (`WITHYOU_ATTESTED_DAILY_GENERATION_LIMIT`, default 10) in addition to the owner cap, and every output is watermarked.
- **`verified`**: the speaker is present and records a consent statement. The voice shows a "Verified consent" badge and only the owner cap applies.

Verification is an optional upgrade from an attested voice, not a gate at creation (confirmed with the product owner). Flow:

1. `POST /api/voices/:id/consent/challenge` creates a single-use challenge: a fixed statement ("I am the speaker and I consent to having my voice preserved.") plus four distinct words drawn at random from a 256-word list (~2^32 combinations), expiring after 10 minutes. The statement avoids the brand name, which speech recognition splits unpredictably ("with you"). The phrase is stored in `consent_challenges`; issuing a new phrase invalidates the voice's older ones.
2. The user records the phrase with the existing recorder. `POST /api/voices/:id/consent/verify` atomically marks the challenge used (a used or expired challenge is rejected), stores the clip privately in R2, and sends the clip, the bound reference recording, and the expected phrase to the inference service.
3. The service returns a normalized transcript match score (1 − word error rate against the expected phrase, after lower-casing and removing punctuation, accents and contractions), the ECAPA cosine similarity between clip and reference, a pass/fail decision against thresholds calibrated in `docs/results/phase-1.md`, and reason codes (`transcript_mismatch`, `speaker_mismatch`, `too_short`, `no_speech`).
4. On pass, the voice records `consent_tier='verified'`, `consent_verified_at`, both scores, the clip's object key, and **`consent_reference_recording_id`** — the exact original recording the voice was compared with.

**Binding consent to a recording.** Cloning previously used the newest original recording. Verified voices now clone from `consent_reference_recording_id`. Replacing the voice sample (`/reference`) downgrades the voice to `attested` and clears the binding, so a verification of clip A can never authorize cloning clip B.

**Existing clones.** If the voice already has a provider clone made from a different recording than the one consent was checked against, verification deletes that clone (and its localized variants) so the next keepsake is cloned from the verified sample.

**Evidence and deletion.** Consent clips live under `<owner>/consent/<id>` in the private bucket and are deleted with the voice, the bound recording, or the account. Challenge rows are deleted with the voice and account.

## Consequences

- Legacy and memorial use cases keep working unchanged, with tighter rate limits.
- The random words make a pre-recorded or replayed statement fail the transcript check; the speaker check makes a different person reading the phrase fail. Neither defends against a high-quality real-time voice clone of the speaker reading the phrase — that limit is stated in `docs/SAFETY.md`.
- Thresholds trade false rejects (frustrated genuine speakers, who can retry) against false accepts; the operating point is chosen from a measured ROC, not guessed.
- One more private R2 object type and one more table must stay inside the deletion cascade (integration-tested).

## Alternatives considered

- **Require verification for every new voice:** strongest guarantee, but breaks the memorial use case the product exists for.
- **Verified-or-pending at creation:** considered; rejected in favor of a simpler attested default with an upgrade path.
- **Text-independent speaker check only:** a replay of any old recording would pass.
- **Identity-document checks:** disproportionate data collection for a keepsake product and outside the pilot's privacy model.
