# ADR 0004: Watermark every keepsake with AudioSeal

- Status: accepted
- Date: 2026-12-03

## Context

Synthetic speech from WithYou should be identifiable as synthetic after it leaves the app. The EU AI Act (Article 50(2)) requires providers of systems generating synthetic audio to mark outputs in a machine-readable, detectable way, and California's AI Transparency Act (SB 942) requires covered providers to embed latent disclosures and offer a free detection tool. WithYou is a small pilot and may not be a covered provider, but building to those obligations is the right default for a voice-cloning product.

Metadata (ID3/RIFF tags, C2PA manifests) is removed by any re-encode or screen recording, so a latent, signal-level watermark is needed.

## Decision

Use **Meta AudioSeal** (`audioseal` on PyPI) with the 16-bit generator `audioseal_wm_16bits` and detector `audioseal_detector_16bits`.

- **License:** the code is MIT-licensed, and since April 2024 the model weights are also released under the MIT license ("We have updated our license to full MIT license (including the license for the model weights)!" — github.com/facebookresearch/audioseal README). Commercial use, modification, and redistribution are permitted with the copyright notice; the notice is reproduced in `services/audio-ml/THIRD_PARTY_NOTICES.md`.
- **Where:** every generated keepsake is watermarked by the inference service **before** it is written to R2, on creation and on every regeneration. If the service is unavailable, generation fails closed — an unwatermarked keepsake is never stored (product-owner decision).
- **Sample rate:** AudioSeal is trained at 16 kHz. The service resamples to 16 kHz, computes the watermark residual, resamples the residual back to the source rate, and adds it, so output keeps the provider's sample rate and length.
- **Payload:** 16 bits = a 4-bit WithYou scheme tag (`0b1011`) + 12 random bits per keepsake. The tag lets the public checker distinguish WithYou audio from other AudioSeal users; the random bits are stored on the recording row and link a detected clip back to a row only for the owner and operator. The public checker never reveals the payload's owner.
- **Recorded on the row:** `watermark_payload`, `watermark_model` (e.g. `audioseal-0.1.4/wm_16bits`), `watermark_detection_score` (detector probability measured on the stored file immediately after embedding).
- **Public checker:** `/verify` and `POST /api/provenance/detect` accept a clip without an account, never store it, and are rate-limited per network fingerprint and globally per day.

## Consequences

- Provenance survives common re-encoding; the robustness table in `docs/results/phase-1.md` measures how far (MP3 64/128 kbps, Opus, 16 kHz resampling, noise at 20/10 dB SNR, ±5% speed, trimming) and the false-positive rate on clean audio.
- Watermarking adds latency to every generation and makes the inference service a hard dependency of generation.
- A determined attacker with model access can remove or forge an AudioSeal mark (the weights are public); watermarking supports good-faith provenance checks and is not proof of authenticity. `docs/SAFETY.md` states this.

## Alternatives considered

- **Provider-side watermarks:** not exposed or verifiable by Cartesia's API, and would not cover a future fallback provider.
- **Metadata or C2PA only:** stripped by re-encoding; can be layered on later.
- **WavMark / Timbre / proprietary SDKs:** WavMark is MIT but less robust at low bitrates in published comparisons; proprietary SDKs add a vendor and cost. AudioSeal also offers sample-level localization and fast detection.
- **AudioSeal 0.2 streaming models:** newer, but the 16-bit models are the documented, widely evaluated baseline; switching is a model-version change recorded on each row.
