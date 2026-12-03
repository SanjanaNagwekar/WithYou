from __future__ import annotations

import io
import math
import os
import struct

import numpy as np
import pytest
from fastapi.testclient import TestClient

os.environ["AUDIO_ML_EAGER_LOAD"] = "0"

from app.main import create_app  # noqa: E402
from app.models import Backends, Detection, Segment, Transcript  # noqa: E402


class FakeTranscriber:
    version = "fake-asr"

    def __init__(self) -> None:
        self.text = "I am the speaker and I consent to having my voice preserved. harbor lantern maple violet"

    def transcribe(self, samples, language):
        return Transcript(text=self.text, language=language or "en", language_probability=0.99,
                          segments=[Segment(0.0, round(samples.size / 16000, 2), self.text)])


class FakeSpeaker:
    version = "fake-ecapa"

    def __init__(self) -> None:
        self.value = 0.71

    def similarity(self, first, second):
        return self.value


class FakeWatermarker:
    """Marks audio by remembering the payload; detects only what it marked."""

    version = "fake-audioseal"

    def __init__(self) -> None:
        self.marked: dict[int, int] = {}

    def embed(self, samples, rate, payload):
        out = samples.copy()
        self.marked[out.size] = payload
        return out

    def detect(self, samples, rate):
        payload = self.marked.get(samples.size)
        return Detection(probability=0.99 if payload is not None else 0.01, payload=payload or 0)


@pytest.fixture
def backends() -> Backends:
    return Backends(transcriber=FakeTranscriber(), speaker=FakeSpeaker(), watermarker=FakeWatermarker())


@pytest.fixture
def client(backends):
    with TestClient(create_app(lambda: backends)) as test_client:
        yield test_client


def tone_wav(seconds: float = 3.0, rate: int = 22050, frequency: float = 220.0) -> bytes:
    count = int(seconds * rate)
    frames = b"".join(
        struct.pack("<h", int(0.2 * 32767 * math.sin(2 * math.pi * frequency * i / rate))) for i in range(count)
    )
    header = b"RIFF" + struct.pack("<I", 36 + len(frames)) + b"WAVEfmt " + struct.pack(
        "<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16
    ) + b"data" + struct.pack("<I", len(frames))
    return header + frames


@pytest.fixture
def wav() -> bytes:
    return tone_wav()


def as_file(data: bytes, name: str = "clip.wav"):
    return (name, io.BytesIO(data), "audio/wav")


def silence(seconds: float, rate: int = 16000) -> np.ndarray:
    return np.zeros(int(seconds * rate), dtype=np.float32)
