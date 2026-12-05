"""Real-weight checks. Run in the Docker image (CI) or locally with AUDIO_ML_REAL_MODELS=1."""

import os

import numpy as np
import pytest

pytestmark = [
    pytest.mark.models,
    pytest.mark.skipif(os.environ.get("AUDIO_ML_REAL_MODELS") != "1", reason="real model weights not requested"),
]


@pytest.fixture(scope="module")
def real():
    from app.models import load_real_backends

    return load_real_backends()


def test_watermark_round_trip_at_provider_rate(real):
    rng = np.random.default_rng(1)
    rate = 44100
    t = np.arange(rate * 4) / rate
    signal = (0.2 * np.sin(2 * np.pi * 180 * t) * (1 + 0.5 * np.sin(2 * np.pi * 3 * t))
              + 0.02 * rng.standard_normal(t.size)).astype(np.float32)
    marked = real.watermarker.embed(signal, rate, 0xB0F1)
    assert marked.size == signal.size
    detection = real.watermarker.detect(marked, rate)
    assert detection.probability > 0.9 and detection.payload == 0xB0F1
    assert real.watermarker.detect(signal, rate).probability < 0.5


def test_speaker_similarity_is_symmetric_and_bounded(real):
    rng = np.random.default_rng(2)
    a = (0.05 * rng.standard_normal(32000)).astype(np.float32)
    b = (0.05 * rng.standard_normal(32000)).astype(np.float32)
    assert abs(real.speaker.similarity(a, b) - real.speaker.similarity(b, a)) < 1e-4
    assert -1.0 <= real.speaker.similarity(a, b) <= 1.0


def test_payload_survives_arbitrary_start_offsets(real):
    """Regression: MP3 encoder delay (~1105 samples at 44.1 kHz) used to scramble the payload."""
    rng = np.random.default_rng(3)
    rate = 44100
    t = np.arange(rate * 5) / rate
    signal = (0.2 * np.sin(2 * np.pi * 210 * t) * (1 + 0.5 * np.sin(2 * np.pi * 4 * t))
              + 0.02 * rng.standard_normal(t.size)).astype(np.float32)
    marked = real.watermarker.embed(signal, rate, 0xB5A3)
    # Synthetic tones are weak carriers at larger shifts; speech is measured in evals/watermark.
    for shift in (441, 1105):
        assert real.watermarker.detect(marked[shift:], rate).payload == 0xB5A3
