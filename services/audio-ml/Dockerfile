# syntax=docker/dockerfile:1.7
# WithYou audio-ml: CPU inference for ASR, speaker verification and AudioSeal watermarking.
FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    AUDIO_ML_MODEL_DIR=/models \
    HF_HOME=/models/hf \
    OMP_NUM_THREADS=2
# g++: AudioSeal uses torch.compile, whose CPU backend compiles C++ kernels at first use.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg g++ \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home /srv app
WORKDIR /srv
COPY pyproject.toml ./
COPY app ./app
# CPU-only PyTorch wheels (no CUDA payload); everything else from PyPI at exact pins.
RUN pip install --index-url https://download.pytorch.org/whl/cpu --extra-index-url https://pypi.org/simple .
COPY scripts ./scripts
# Models are baked into the image: cold starts never download weights, and the
# image digest pins the exact weights the consent thresholds were calibrated on.
RUN python scripts/download_models.py
ENV HF_HUB_OFFLINE=1
# Load (and warm) every model once offline, which also materialises SpeechBrain's runtime files.
RUN AUDIO_ML_EAGER_LOAD=1 python -c "from app.models import load_real_backends; load_real_backends()" \
    && chown -R app /models
USER app
EXPOSE 8080
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1 --timeout-keep-alive 30"]

# CI target (docker build --target test): same image plus pytest, running the real-weight tests too.
FROM base AS test
USER root
RUN pip install pytest==9.2.0 httpx==0.29.0
COPY tests ./tests
USER app
ENV AUDIO_ML_REAL_MODELS=1
CMD ["python", "-m", "pytest", "-q"]

# Runtime image. Kept last so a plain build (and Cloud Run's --source deploy) produces it.
FROM base AS runtime
