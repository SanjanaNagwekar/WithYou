"""FastAPI entry point. Stateless: uploads are decoded in memory and never persisted."""

from __future__ import annotations

import os
import time
import uuid
from contextlib import asynccontextmanager
from typing import Callable

from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.responses import JSONResponse, Response

from app import API_VERSION
from app.audio import MAX_INPUT_BYTES, AudioError, decode, duration_seconds, encode_wav
from app.consent import ConsentThresholds, decide
from app.logging_setup import configure
from app.models import DETECTION_THRESHOLD, Backends, load_real_backends
from app.payload import has_withyou_tag
from app.text import normalize, phrase_match_score

logger = configure()


def create_app(backend_factory: Callable[[], Backends] = load_real_backends) -> FastAPI:
    state: dict[str, Backends] = {}

    def backends() -> Backends:
        if "value" not in state:
            state["value"] = backend_factory()
        return state["value"]

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        # Load and warm models before Cloud Run routes traffic to this instance.
        if os.environ.get("AUDIO_ML_EAGER_LOAD", "1") == "1":
            backends()
        yield

    app = FastAPI(
        title="WithYou audio-ml", version=API_VERSION, docs_url=None, redoc_url=None, lifespan=lifespan
    )

    @app.middleware("http")
    async def log_requests(request: Request, call_next):
        request_id = request.headers.get("x-request-id") or uuid.uuid4().hex
        started = time.perf_counter()
        response = await call_next(request)
        response.headers["x-request-id"] = request_id
        response.headers["x-audio-ml-api-version"] = API_VERSION
        logger.info(
            "request",
            extra={"fields": {
                "request_id": request_id,
                "route": request.url.path,
                "status": response.status_code,
                "duration_ms": round((time.perf_counter() - started) * 1000),
                "input_bytes": int(request.headers.get("content-length") or 0),
                "outcome": response.headers.get("x-outcome", "ok" if response.status_code < 400 else "error"),
            }},
        )
        return response

    @app.exception_handler(AudioError)
    async def audio_error(_: Request, error: AudioError):
        return JSONResponse({"error": error.code}, status_code=422, headers={"x-outcome": error.code})

    async def read(upload: UploadFile) -> bytes:
        data = await upload.read(MAX_INPUT_BYTES + 1)
        if len(data) > MAX_INPUT_BYTES:
            raise AudioError("audio_too_large")
        return data

    @app.get("/v1/health")
    def health():
        loaded = "value" in state
        body = {"status": "ok", "api_version": API_VERSION, "models_loaded": loaded}
        if loaded:
            b = state["value"]
            body["models"] = {
                "asr": b.transcriber.version,
                "speaker": b.speaker.version,
                "watermark": b.watermarker.version,
            }
        return body

    @app.post("/v1/transcribe")
    async def transcribe(audio: UploadFile = File(...), language: str | None = Form(None)):
        samples, rate = decode(await read(audio))
        result = backends().transcriber.transcribe(samples, language or None)
        return {
            "text": result.text,
            "language": result.language,
            "language_probability": result.language_probability,
            "duration_s": round(duration_seconds(samples, rate), 3),
            "segments": [segment.__dict__ for segment in result.segments],
            "model": backends().transcriber.version,
        }

    @app.post("/v1/speaker/similarity")
    async def speaker_similarity(audio_a: UploadFile = File(...), audio_b: UploadFile = File(...)):
        first, _ = decode(await read(audio_a))
        second, _ = decode(await read(audio_b))
        return {
            "similarity": round(backends().speaker.similarity(first, second), 4),
            "model": backends().speaker.version,
        }

    @app.post("/v1/consent/verify")
    async def consent_verify(
        consent_audio: UploadFile = File(...),
        reference_audio: UploadFile = File(...),
        expected_phrase: str = Form(..., min_length=8, max_length=300),
        language: str = Form("en"),
    ):
        consent, rate = decode(await read(consent_audio))
        reference, _ = decode(await read(reference_audio))
        b = backends()
        transcript = b.transcriber.transcribe(consent, language or None)
        thresholds = ConsentThresholds.from_environment()
        decision = decide(
            transcript_score=phrase_match_score(expected_phrase, transcript.text),
            speaker_similarity=b.speaker.similarity(consent, reference),
            consent_seconds=duration_seconds(consent, rate),
            heard_any_words=bool(normalize(transcript.text)),
            thresholds=thresholds,
        )
        # The transcript itself is deliberately not returned: the Worker needs only scores.
        return JSONResponse(
            {
                "passed": decision.passed,
                "transcript_score": decision.transcript_score,
                "speaker_similarity": decision.speaker_similarity,
                "reasons": decision.reasons,
                "thresholds": {"transcript": thresholds.transcript, "speaker": thresholds.speaker},
                "models": {"asr": b.transcriber.version, "speaker": b.speaker.version},
            },
            headers={"x-outcome": "passed" if decision.passed else "failed"},
        )

    @app.post("/v1/watermark/embed")
    async def watermark_embed(audio: UploadFile = File(...), payload: int = Form(..., ge=0, le=65535)):
        samples, rate = decode(await read(audio), sample_rate=None)
        watermarker = backends().watermarker
        marked = watermarker.embed(samples, rate, payload)
        wav = encode_wav(marked, rate)
        # Score the stored artifact (after 16-bit quantisation), not the float signal.
        stored, stored_rate = decode(wav, sample_rate=None)
        detection = watermarker.detect(stored, stored_rate)
        return Response(
            content=wav,
            media_type="audio/wav",
            headers={
                "x-watermark-model": watermarker.version,
                "x-watermark-detection-score": f"{detection.probability:.4f}",
                "x-watermark-payload-match": "1" if detection.payload == payload else "0",
            },
        )

    @app.post("/v1/watermark/detect")
    async def watermark_detect(audio: UploadFile = File(...)):
        samples, rate = decode(await read(audio), sample_rate=None)
        watermarker = backends().watermarker
        detection = watermarker.detect(samples, rate)
        detected = detection.probability >= DETECTION_THRESHOLD
        return {
            "detected": detected,
            "probability": round(detection.probability, 4),
            "payload": detection.payload if detected else None,
            "withyou": detected and has_withyou_tag(detection.payload),
            "model": watermarker.version,
        }

    return app


app = create_app()
