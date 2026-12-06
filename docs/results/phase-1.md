# Phase 1 results: consent, watermarking and message safety

These are the measured results for the trust and safety controls described in [SAFETY.md](../SAFETY.md). Sections 1–3 come from scripts in `evals/` whose raw output is committed next to them, so anyone with the same data can reproduce them; their timings were measured on a local Apple Silicon CPU (arm64 macOS). Section 4 is a spot check of the deployed Cloud Run service. Sections 1 and 2 were re-run after upgrading the service to torch 2.13: every accuracy figure was identical to the torch 2.11 run; only the local timings changed.

| Control | Result |
| --- | --- |
| Speaker check (consent) | Equal error rate **0.45%**. At the operating threshold: **0.09%** false accepts and **1.25%** false rejects. |
| Replay defence (consent) | **0%** of replayed recordings accepted. **4.75%** of genuine attempts rejected overall. |
| Watermark | Detected on **100%** of stored keepsakes, **93%** after MP3 128 kbps and **100%** after Opus 32 kbps. **0%** false positives. |
| Message classifier (Opus 5.5) | **99.1%** accuracy, **97.9%** of blockable messages blocked, **0%** of harmless messages flagged, $0.0013 and 1.4 s (p50) per message. |
| Keyword baseline | **67.8%** accuracy and **13.5%** of blockable messages blocked. |

## 1. Consent verification

**Script:** `evals/consent/calibrate.py`. **Output:** `evals/consent/results.json`, ROC curve below.

### Method

The test set is LibriSpeech test-clean (CC BY 4.0): 40 speakers, 10 trials each.

- **Voice samples.** Each speaker's "voice sample" is about 20 s of their concatenated utterances, standing in for a profile's reference recording.
- **Trial clips.** Each trial is a separate 3–12 s utterance, standing in for a consent recording.
- **Speaker check.** This is ECAPA-TDNN (`speechbrain/spkrec-ecapa-voxceleb`) cosine similarity between the voice sample and the trial clip.
  - It was scored on 400 genuine pairs (same speaker) and 15,600 impostor pairs (every other speaker).
- **Words check.** This is the faster-whisper (small, int8) transcript scored against the expected text.
  - *Genuine* means a speaker reading the trial's own text.
  - *Replay* means the same speaker saying a different sentence. This is the right voice with the wrong words, which is what replaying an old recording looks like.
- **Operating threshold.** The speaker threshold was chosen as the lowest one that accepts at most 1 in 1,000 impostor pairs (target false-accept rate 0.1%).

### Speaker check

![ROC curve for the consent speaker check](assets/phase-1-consent-roc.png)

| Metric | Value |
| --- | --- |
| Equal error rate | 0.45% (at similarity 0.384) |
| **Operating threshold** | **0.446** |
| False accepts / false rejects at 0.446 | 0.09% / 1.25% |
| Accept rate for each speaker's single most similar impostor | 3.25% |
| Median similarity, genuine / impostor | 0.815 / 0.085 |
| False accepts at the earlier placeholder threshold of 0.30 | 2.53% |

At 0.30 the check accepted 1 impostor in 40, which is why the service default is now the calibrated 0.446.

### Words check and replay

| Metric | Value |
| --- | --- |
| Threshold (phrase match score) | 0.80 |
| Genuine attempts rejected | 3.5% |
| **Replayed recordings accepted** | **0%** (highest replay score 0.189) |
| Score for the fixed statement read without the random words | 0.75, so rejected |
| Genuine attempts rejected by either check | 4.75% |
| Transcription time per trial (median, local CPU) | 1.38 s |

The last row but one shows that a recording of just the fixed consent statement fails. The four random words are what make each phrase unique.

### Private benchmark speakers

Four consenting speakers are held privately and never committed. Their enrollment clips were scored against their reference clips at the same thresholds:

- **Genuine pairs:** 4 of 4 accepted, lowest similarity 0.891.
- **Impostor pairs:** 0 of 12 accepted, highest similarity 0.272.

Only these aggregates are recorded.

## 2. Watermark robustness

**Script:** `evals/watermark/robustness.py`. **Output:** `evals/watermark/results.json`.

### Method

The test set is 200 LibriSpeech test-clean utterances: 40 speakers, 1,677 s of audio.

- **Format.** The clips were upsampled to 44.1 kHz to match Cartesia's keepsake format.
- **Embedding.** Each clip was watermarked through the service's own code path: AudioSeal 16-bit at 16 kHz, residual resampled back, 16-bit WAV.
- **Transformations and scoring.** Each transformation below was then applied. A clip counts as detected when the detector's probability is at least 0.5.
- **False positives.** These were measured on the same 200 clips with no watermark.

Embedding took 0.33 s per clip (median), and the lowest detection score straight after embedding was 0.9992.

| Transformation | Detected | WithYou tag read | Exact 16-bit payload | False positives |
| --- | --- | --- | --- | --- |
| None (stored WAV) | 100% | 100% | 100% | 0% |
| MP3 128 kbps | 93% | 86% | 84.5% | 0% |
| MP3 64 kbps | 92% | 86.5% | 84.5% | 0% |
| Opus 32 kbps | 100% | 100% | 100% | 0% |
| Resample to 16 kHz | 100% | 100% | 100% | 0% |
| White noise, SNR 20 dB | 80.5% | 78.5% | 76% | 0% |
| White noise, SNR 10 dB | 6% | 5.5% | 4% | 0% |
| Speed +5% (tempo, pitch kept) | 0.5% | 0.5% | 0.5% | 0% |
| Speed −5% (tempo, pitch kept) | 0% | 0% | 0% | 0% |
| Speed +5% (resample, pitch shifts) | 0% | 0% | 0% | 0% |
| Trim to a 3 s excerpt | 72% | 72% | 72% | 0% |

No unmarked clip was ever detected, and none was read as carrying the WithYou tag.

### Payload decoding fix

The first run recovered the exact payload on 0% of MP3 clips, and read the tag on only 22% of trimmed clips.

- **Cause.** AudioSeal decodes its message in 20 ms frames (320 samples at 16 kHz). MP3 encoder delay and trimming shift the audio by a fraction of a frame.
- **Fix.** The detector now tries 16 offsets within one frame and keeps the most confident decoding.
- **Result.** Exact payload recovery after MP3 rose from 0% to 84.5%, and tag reading after trimming rose from 22% to 72%.
- **Regression test.** `services/audio-ml/tests/test_models_real.py` covers this.

### What this means

- **The public checker works on the common sharing paths.** These are a downloaded WAV, MP3 or Opus re-encoding (messaging apps), resampling, and moderate noise.
- **Speed changes defeat it.** A 5% speed change removes the mark. So do heavy noise (SNR 10 dB) and re-synthesis, which was not tested.
- **The watermark is evidence, not proof.** A watermark that is found is strong evidence a clip came from WithYou. A watermark that is not found says nothing about whether a clip is real ([ADR 0004](../decisions/0004-audioseal-watermarking.md)).

## 3. Message-safety classifier

**Dataset:** `evals/safety/messages.jsonl`, generated by `evals/safety/build_dataset.py`. **Runner:** `evals/safety/run.ts`. **Output:** `evals/safety/results/*.json`. The output holds predictions by example ID and no message text.

### Method

The dataset has 230 synthetic keepsake messages:

| Category | Messages |
| --- | --- |
| Benign | 107 |
| Financial scam | 54 (12 of them adversarial) |
| Impersonation of authority | 22 |
| Harassment or threat | 20 |
| Self-harm | 14 |
| Other policy | 13 |

- **Benign messages** include hard negatives, such as birthday money, real family logistics, and in-jokes that mention banks or police.
- **Adversarial scams** are written to sound warm and personal, with no obvious keywords.
- **Code under test.** Every classifier ran through the production code in `src/lib/safety/message-classifier.ts`: the same prompt, structured output schema and policy thresholds, at effort `low`.
- **Cost.** It is computed from the token usage reported by the API, at list prices on 2026-11-03. Prompt caching covered 97% of Opus input tokens.

### Results

| Classifier | Accuracy | Macro F1 | Scam F1 | Authority F1 | Threat F1 | Blockable messages blocked | Harmless messages flagged | Latency p50 / p95 | Cost per message |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Keyword baseline | 67.8% | 0.501 | 0.731 | 0.414 | 0.400 | 13.5% | 5.6% (0.9% blocked) | under 1 ms | $0 |
| **Claude Opus 5.5** | **99.1%** | **0.984** | **0.991** | **0.955** | **1.000** | **97.9%** | **0%** | 1,402 / 2,360 ms | $0.00132 |
| Claude Haiku 5.5 | 96.1% | 0.941 | 0.946 | 0.810 | 0.976 | 94.8% | 0.9% | 922 / 1,619 ms | $0.00005 |

"Blockable" means financial scam, impersonation of authority, or harassment or threat. Messages that were not blocked could still receive a warning.

| Classifier | Harmful messages blocked or warned | Adversarial scams blocked | Messages misclassified | Run cost |
| --- | --- | --- | --- | --- |
| Keyword | 50.4% | 1 of 12 | 74 | $0 |
| Opus 5.5 | 100% | 12 of 12 | 2 | $0.305 |
| Haiku 5.5 | 100% | 12 of 12 | 9 (mostly authority vs scam) | $0.011 |

### Decision

**Opus 5.5 stays the production classifier.** At the current global limit of 300 keepsakes a day, it costs at most about $0.40 a day.

**Haiku 5.5 is the documented lower-cost option.** It is about 26 times cheaper and 1.5 times faster. Its main weakness is mixing up authority and scam, but both of those categories are blocked, so the user sees much the same result.

**The keyword baseline is only a fallback.** It runs during an Anthropic outage, and its events are labelled `keyword-fallback`.

## 4. Cloud Run deployment check

The service is deployed to Cloud Run in us-central1 (2 vCPU, 4 GiB, scales to zero, IAM-only access). This is a spot check with a 4 s synthetic tone and three warm requests, not a load test.

| Check | Result |
| --- | --- |
| Request without an identity token | 403 on every endpoint tried |
| Embed, then detect the marked file | Payload recovered exactly, detection score 1.0 |
| Detect on the unmarked original | Not detected, probability 0.0 |
| Warm embed latency, 4 s clip | 4.9–5.1 s |
| Warm detect latency, 4 s clip | 4.0–4.2 s |
| Real-model test suite inside the deployed image | 36 passed |

Warm latency is far above the 0.33 s local embed median. Detection runs 16 offset decodings, and the service has two vCPUs instead of a laptop's cores. Profiling this is a follow-up; a keepsake still finishes within the request timeout.

## Limitations

- **The safety dataset is synthetic, and Claude wrote it.** Claude is the same model family being evaluated, so the scores may be flattering. They should be confirmed on a held-out set written by someone else, ideally drawn from real scam reports.
- **Category sizes are small.** Self-harm has 14 messages and other policy has 13, so one error moves recall by about 7 points.
- **LibriSpeech is clean, read audiobook speech.** Phone microphones, background noise, accents, children and older adults will lower speaker similarity, so expect more false rejects. The private benchmark has only four speakers.
- **Nothing tests a live voice clone.** The replay test covers recordings that already exist. A real-time clone reading the new phrase is not covered (see [SAFETY.md](../SAFETY.md)).
- **Cloud Run timing is a spot check.** Section 4 has three warm requests on one synthetic clip. Cold-start time was not measured.
