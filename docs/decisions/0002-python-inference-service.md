# ADR 0002: Run audio ML in a separate Python service on Cloud Run

- Status: accepted
- Date: 2026-12-03

## Context

Phase 1 needs speech recognition (consent phrase), speaker verification (consent voice match), and neural audio watermarking (provenance). The strongest open models for these tasks — faster-whisper, SpeechBrain ECAPA-TDNN, and Meta AudioSeal — are PyTorch or CTranslate2 models. Cloudflare Workers cannot load them: there is no native code, no GPU, a 128 MB memory ceiling, and a bundle-size limit far below the weights. The benchmark already uses ECAPA in Python (`benchmarks/evaluation/evaluate.py`), so the production check and the offline evaluation should share a model and a code path.

## Decision

Run the models in one FastAPI service under `services/audio-ml/`, packaged with Docker and deployed to **Google Cloud Run**.

- **Endpoints:** `GET /v1/health`, `POST /v1/transcribe`, `POST /v1/speaker/similarity`, `POST /v1/consent/verify`, `POST /v1/watermark/embed`, `POST /v1/watermark/detect`. Audio is sent as multipart form data; nothing is written to disk beyond request-scoped temporary decoding, and nothing is persisted.
- **Models are downloaded at image build time** (faster-whisper `small` int8, `speechbrain/spkrec-ecapa-voxceleb`, AudioSeal 16-bit generator and detector) so cold starts never fetch weights and the image pins exact model revisions.
- **Pinned dependencies** in `pyproject.toml`; CPU-only PyTorch wheels.
- **Logging** is structured JSON with request ID, route, duration, input byte counts, and outcome category — never transcripts, phrases, or audio.
- **Authentication:** the service is deployed with `--no-allow-unauthenticated`; Cloud Run's IAM layer rejects every call without a Google-signed ID token for a principal holding `roles/run.invoker`. The Worker mints that ID token itself: it signs a JWT with the service-account key (the RS256 signer already used for Translation, moved to `src/lib/providers/google-auth.ts`) carrying `target_audience=<service URL>`, exchanges it at Google's token endpoint for an ID token, and caches it until shortly before expiry.
- **Worker client:** `src/lib/providers/audio-ml.ts` implements an `AudioMlClient` interface. A deterministic mock implements the same interface and is enabled only with `WITHYOU_AUDIO_ML_PROVIDER=mock` **and** `WITHYOU_ALLOW_MOCK_AUDIO_ML=true`, the same two-key opt-in as the voice and translation mocks. CI and Playwright use the mock.
- **Sizing:** 2 vCPU, 4 GiB, concurrency 2, min instances 0, max instances 3, 120 s request timeout. Scale to zero keeps the pilot near-free; the cost is a cold start (measured and reported in `docs/results/phase-1.md`).

## Consequences

- The Worker stays a thin, testable orchestrator; ML dependencies never enter the JavaScript bundle.
- Generation gains one network hop (watermarking) and consent verification gains two model passes. Cold starts are user-visible on the first request after idle.
- A new processor (Google Cloud Run, same Google Cloud project as Translation) receives reference clips, consent clips, and generated audio. The privacy page lists it.
- The service is stateless, so deletion guarantees are unchanged: all user-derived artifacts stay in D1/R2.
- Two deployables must be versioned together; the client sends and the service reports an API version.

## Alternatives considered

- **Modal (serverless GPU):** simpler deploys and faster inference, but a new vendor and account, and GPU is unnecessary for second-long clips. Revisit if CPU latency is unacceptable.
- **Cloudflare Workers AI:** offers Whisper but no speaker verification or watermarking model, and no control over model versions.
- **Third-party APIs per task:** splits user audio across more processors and makes thresholds depend on opaque vendor models.
- **Run inference in the browser (ONNX/WebGPU):** cannot be trusted for a consent or provenance check, because the client controls the result.
