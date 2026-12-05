# Safety and threat model

WithYou clones the voices of people its users love. The same capability can impersonate someone, defraud their family, or put words in their mouth. This document lists the threats WithYou designs against, the control for each, and — just as important — what each control does **not** cover. Measured results for every control are in [Phase 1 results](results/phase-1.md).

## Assets and actors

- **Voice samples and consent recordings** of a speaker, owned by the account that uploaded them.
- **Generated keepsakes**: synthetic speech in that speaker's voice.
- **Listeners**: family members who hear a keepsake, often outside the app.
- **Actors**: the account owner (usually acting in good faith, sometimes not), a fraudster with an account, and a third party who receives a clip.

## Threats and controls

### 1. Cloning a voice without permission

*Example: a user uploads a stranger's voice from a public video.*

| Control | Covers | Does not cover |
| --- | --- | --- |
| **Attested consent** (default tier): the user confirms permission or appropriate authority on every voice and recording upload. | Creates an explicit, timestamped commitment and a terms-of-use basis for removal. | Anyone willing to tick a box falsely. |
| **Attested per-voice cap** (default 10 keepsakes per voice per day, on top of the owner cap). | Limits how much audio an unverified voice can produce, which bounds the damage from a false attestation. | A patient attacker producing a few clips per day. |
| **Verified consent** (optional tier, [ADR 0003](decisions/0003-two-consent-tiers.md)): the speaker reads a single-use phrase; Whisper checks the words and ECAPA checks the voice against the profile's sample. | Shows that the person in the sample was present and said they consent; the badge lets families tell the tiers apart. | The memorial use case (the speaker cannot consent; that is why the attested tier exists). A sample and consent clip that are *both* of the wrong person, recorded by an accomplice. |
| **Consent bound to one recording**: verified voices clone only from the sample that was checked; replacing or deleting it drops the voice to attested. | Prevents verifying with clip A and then cloning clip B. | — |

### 2. Replaying an old recording to fake verification

| Control | Covers | Does not cover |
| --- | --- | --- |
| **Random words**: four words from a 256-word list (2^32 combinations) appended to a fixed statement; a phrase is single-use and expires in 10 minutes; issuing a new phrase invalidates older ones. | Replaying any pre-existing recording, including the voice sample itself or an earlier consent clip. The transcript check rejects a recording of only the fixed statement (its score is below the threshold). | A **live real-time voice clone** of the speaker reading the new phrase. Speaker verification measures similarity, not liveness; WithYou has no anti-spoofing model. |
| **Attempt limits**: 10 verification attempts per voice per day; 20 phrases per account per hour. | Brute-forcing thresholds with many slightly different recordings. | — |

### 3. Scam scripts in a cloned voice

*Example: "Grandma, I'm in jail, wire $2,000 for bail and don't tell Mom."*

| Control | Covers | Does not cover |
| --- | --- | --- |
| **Message classifier** (`src/lib/safety`): Claude with structured output classifies every message into benign, financial scam, impersonation of authority, harassment or threat, self-harm, or other policy. High-confidence scam, authority and threat messages are **blocked**; lower-confidence ones and self-harm or other-policy messages **warn** and need an explicit acknowledgement. | Requests for money, gift cards, crypto, codes or credentials with urgency or secrecy; fake police, banks, courts and agencies; threats; prompt-injection attempts inside the message. Runs after the quota check and before the lock, translation, cloning, synthesis or any quota use. | Scams split across several innocuous keepsakes and stitched together. Audio edited after download. Messages in languages the evaluation did not cover well. A determined user who rephrases until a warning disappears (every decision is logged in `safety_events`). |
| **Fallback**: if the Anthropic API is unavailable or unconfigured, the keyword baseline classifies instead and the event is labelled `keyword-fallback`. | Keeps generation available during an LLM outage (product-owner decision). | The baseline is much weaker; see the results comparison. |
| **Refusals**: Opus 5.5 requests use server-side refusal fallbacks; if the whole chain refuses, the message is treated as "warn". | — | — |

### 4. Synthetic audio passed off as real

| Control | Covers | Does not cover |
| --- | --- | --- |
| **AudioSeal watermark on every keepsake** ([ADR 0004](decisions/0004-audioseal-watermarking.md)), embedded before storage on creation and regeneration; generation fails closed if marking fails. 16-bit payload = 4-bit WithYou tag + 12 random bits, stored on the recording row. | Re-encoding, resampling, moderate noise, speed changes and trimming, to the degree measured in the robustness table. Supports EU AI Act Art. 50(2) and California SB 942 style machine-readable disclosure. | **Watermark stripping by a capable attacker.** AudioSeal's weights are public, so an attacker can train or optimise against the detector, or re-synthesise the speech. A watermark supports good-faith provenance checks; it is not proof that unmarked audio is real. |
| **Public checker** (`/verify`, `POST /api/provenance/detect`): no account, uploads analysed in memory and never stored, rate-limited per network (10/hour) and globally (500/day). Reports only whether a WithYou mark is present. | Lets a listener check a suspicious clip. | Identifying who made a clip; the payload is never revealed publicly. |

### 5. Leaking what users wrote or recorded

| Control | Covers |
| --- | --- |
| No message text, transcript, or raw provider error is written to `safety_events`, `consent_attempts`, `generation_runs` or logs; the inference service logs only request ID, route, status, duration, byte count and outcome. The consent endpoint returns scores, not the transcript. | Telemetry and audit records. |
| Consent clips that fail verification are not stored. Consent evidence, challenges, attempts and safety events are deleted with the voice, the bound sample (evidence) and the account; integration tests prove each cascade. | Retention. |
| The inference service accepts only Google-signed ID tokens for the Worker's service account (Cloud Run IAM). | Direct access to the service. |

## Residual risks and next steps

- **Liveness / anti-spoofing** for the verified tier (an ASVspoof-style countermeasure model) — the largest remaining gap.
- **Calibration on more speakers and conditions** (phone microphones, accents, children and older adults). LibriSpeech is read audiobook speech.
- **Human review of the safety dataset** and a held-out set written by someone other than the prompt author, to remove author bias.
- **C2PA manifests** alongside the latent watermark.
- **Abuse reporting** from the public checker to the operator.
