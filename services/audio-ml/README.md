# audio-ml

Stateless FastAPI inference service for WithYou (see [ADR 0002](../../docs/decisions/0002-python-inference-service.md)).

| Endpoint | Input (multipart) | Output |
| --- | --- | --- |
| `GET /v1/health` | — | status, API version, loaded model versions |
| `POST /v1/transcribe` | `audio`, optional `language` | text, language, timestamped segments (faster-whisper `small`, int8) |
| `POST /v1/speaker/similarity` | `audio_a`, `audio_b` | ECAPA cosine similarity |
| `POST /v1/consent/verify` | `consent_audio`, `reference_audio`, `expected_phrase`, `language` | `passed`, `transcript_score`, `speaker_similarity`, `reasons`, thresholds (no transcript) |
| `POST /v1/watermark/embed` | `audio`, `payload` (0–65535) | watermarked 16-bit WAV at the source sample rate; `x-watermark-model`, `x-watermark-detection-score` headers |
| `POST /v1/watermark/detect` | `audio` | `detected`, `probability`, `payload`, `withyou` (scheme tag present) |

Uploads are decoded in memory with FFmpeg and never written to storage. Logs are JSON lines with request ID, route, status, duration, byte count and outcome only.

## Local development

```bash
cd services/audio-ml
python3 -m venv .venv && .venv/bin/pip install -e '.[dev]'
.venv/bin/python -m pytest -q                       # fake backends, no weights
AUDIO_ML_MODEL_DIR=$PWD/.models .venv/bin/python scripts/download_models.py
AUDIO_ML_REAL_MODELS=1 AUDIO_ML_MODEL_DIR=$PWD/.models HF_HUB_OFFLINE=1 .venv/bin/python -m pytest -q
AUDIO_ML_MODEL_DIR=$PWD/.models HF_HUB_OFFLINE=1 .venv/bin/uvicorn app.main:app --port 8080
```

Point a local Worker at it with `WITHYOU_AUDIO_ML_PROVIDER=service` and `WITHYOU_AUDIO_ML_URL=http://127.0.0.1:8080`; local URLs skip Google ID tokens.

## Deploy

`scripts/deploy-cloud-run.sh` builds the Dockerfile with Cloud Build and deploys with `--no-allow-unauthenticated` (2 vCPU, 4 GiB, concurrency 2, scale to zero). Consent thresholds are environment variables (`CONSENT_TRANSCRIPT_THRESHOLD`, `CONSENT_SPEAKER_THRESHOLD`) whose defaults come from the calibration in `docs/results/phase-1.md`.
