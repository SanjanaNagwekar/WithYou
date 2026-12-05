"""Model backends. Real backends load pinned weights from AUDIO_ML_MODEL_DIR; tests use fakes."""

from __future__ import annotations

import json
import os
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np

from app.audio import ANALYSIS_SAMPLE_RATE, resample
from app.payload import PAYLOAD_BITS, from_bits, to_bits

MODEL_DIR = Path(os.environ.get("AUDIO_ML_MODEL_DIR", "/models"))
WHISPER_SIZE = os.environ.get("AUDIO_ML_WHISPER_MODEL", "small")
SPEAKER_MODEL_ID = "speechbrain/spkrec-ecapa-voxceleb"
WATERMARK_GENERATOR = "audioseal_wm_16bits"
WATERMARK_DETECTOR = "audioseal_detector_16bits"
DETECTION_THRESHOLD = 0.5


@dataclass(frozen=True)
class Segment:
    start: float
    end: float
    text: str


@dataclass(frozen=True)
class Transcript:
    text: str
    language: str
    language_probability: float
    segments: list[Segment]


@dataclass(frozen=True)
class Detection:
    probability: float
    payload: int


class Transcriber(Protocol):
    version: str

    def transcribe(self, samples: np.ndarray, language: str | None) -> Transcript: ...


class SpeakerEncoder(Protocol):
    version: str

    def similarity(self, first: np.ndarray, second: np.ndarray) -> float: ...


class Watermarker(Protocol):
    version: str

    def embed(self, samples: np.ndarray, rate: int, payload: int) -> np.ndarray: ...

    def detect(self, samples: np.ndarray, rate: int) -> Detection: ...


@dataclass
class Backends:
    transcriber: Transcriber
    speaker: SpeakerEncoder
    watermarker: Watermarker


def _manifest() -> dict[str, str]:
    path = MODEL_DIR / "manifest.json"
    return json.loads(path.read_text()) if path.exists() else {}


class WhisperTranscriber:
    def __init__(self) -> None:
        from faster_whisper import WhisperModel

        pinned = _manifest().get("whisper_path")
        self._model = WhisperModel(
            str(MODEL_DIR / pinned) if pinned else WHISPER_SIZE,
            device="cpu",
            compute_type="int8",
            download_root=str(MODEL_DIR / "whisper"),
        )
        self._lock = threading.Lock()
        self.version = f"faster-whisper/{WHISPER_SIZE}-int8"

    def transcribe(self, samples: np.ndarray, language: str | None) -> Transcript:
        with self._lock:
            segments, info = self._model.transcribe(
                samples,
                language=language,
                beam_size=5,
                vad_filter=True,
                condition_on_previous_text=False,
            )
            collected = [
                Segment(start=round(s.start, 2), end=round(s.end, 2), text=s.text.strip())
                for s in segments
            ]
        return Transcript(
            text=" ".join(segment.text for segment in collected).strip(),
            language=info.language,
            language_probability=round(float(info.language_probability), 4),
            segments=collected,
        )


class EcapaSpeakerEncoder:
    def __init__(self) -> None:
        import torch
        from speechbrain.inference.speaker import EncoderClassifier

        revision = _manifest().get("ecapa_revision", "unpinned")
        source = MODEL_DIR / f"speechbrain-ecapa-{revision}"
        self._torch = torch
        local = source.exists()
        self._model = EncoderClassifier.from_hparams(
            source=str(source) if local else SPEAKER_MODEL_ID,
            savedir=str(MODEL_DIR / "speechbrain-ecapa-runtime"),
            run_opts={"device": "cpu"},
            # The published hparams point at the Hub; load the pinned snapshot instead.
            overrides={"pretrained_path": str(source)} if local else {},
        )
        self._lock = threading.Lock()
        self.version = f"speechbrain-ecapa-voxceleb@{revision[:12]}"

    def _embed(self, samples: np.ndarray):
        waveform = self._torch.from_numpy(np.ascontiguousarray(samples, dtype=np.float32)).unsqueeze(0)
        with self._torch.no_grad():
            return self._model.encode_batch(waveform).squeeze()

    def similarity(self, first: np.ndarray, second: np.ndarray) -> float:
        with self._lock:
            a, b = self._embed(first), self._embed(second)
        return float(self._torch.nn.functional.cosine_similarity(a, b, dim=0).item())


class AudioSealWatermarker:
    """Embeds at 16 kHz and adds the resampled residual at the source rate."""

    def __init__(self) -> None:
        import torch
        from audioseal import AudioSeal

        os.environ.setdefault("AUDIOSEAL_CACHE_DIR", str(MODEL_DIR))
        self._torch = torch
        self._generator = AudioSeal.load_generator(WATERMARK_GENERATOR)
        self._detector = AudioSeal.load_detector(WATERMARK_DETECTOR)
        self._generator.eval()
        self._detector.eval()
        self._lock = threading.Lock()
        from importlib.metadata import version

        self.version = f"audioseal-{version('audioseal')}/wm_16bits"

    def embed(self, samples: np.ndarray, rate: int, payload: int) -> np.ndarray:
        analysis = resample(samples, rate, ANALYSIS_SAMPLE_RATE)
        tensor = self._torch.from_numpy(np.ascontiguousarray(analysis, dtype=np.float32))[None, None, :]
        message = self._torch.tensor([to_bits(payload)], dtype=self._torch.int32)
        with self._lock, self._torch.no_grad():
            residual = self._generator.get_watermark(tensor, sample_rate=ANALYSIS_SAMPLE_RATE, message=message)
        residual_np = residual.squeeze().cpu().numpy()
        residual_np = resample(residual_np, ANALYSIS_SAMPLE_RATE, rate)
        length = min(samples.size, residual_np.size)
        output = samples.copy()
        output[:length] += residual_np[:length]
        return np.clip(output, -1.0, 1.0)

    # Payload decoding is periodic in the start offset with a 320-sample (20 ms) frame at
    # 16 kHz: bit accuracy is ~1.0 on a frame boundary and near chance half a frame away.
    # Codecs (MP3 encoder delay) and trimming move the start arbitrarily, so decode at
    # several sub-frame offsets and keep the most confident message. Detection itself is
    # shift-invariant and uses the full clip.
    FRAME = 320
    OFFSET_STEP = 20

    def _tensor(self, samples: np.ndarray):
        return self._torch.from_numpy(np.ascontiguousarray(samples, dtype=np.float32))[None, None, :]

    def detect(self, samples: np.ndarray, rate: int) -> Detection:
        analysis = resample(samples, rate, ANALYSIS_SAMPLE_RATE)
        best_bits: np.ndarray | None = None
        best_confidence = -1.0
        with self._lock, self._torch.no_grad():
            probability, _ = self._detector.detect_watermark(self._tensor(analysis), sample_rate=ANALYSIS_SAMPLE_RATE)
            for offset in range(0, self.FRAME, self.OFFSET_STEP):
                if analysis.size - offset < ANALYSIS_SAMPLE_RATE // 2:
                    break
                _, message = self._detector(self._tensor(analysis[offset:]), sample_rate=ANALYSIS_SAMPLE_RATE)
                bit_probabilities = message.squeeze().cpu().numpy()[:PAYLOAD_BITS]
                confidence = float(np.mean(np.abs(bit_probabilities - 0.5)))
                if confidence > best_confidence:
                    best_confidence, best_bits = confidence, bit_probabilities
        bits = [] if best_bits is None else [int(value > 0.5) for value in best_bits]
        return Detection(probability=float(probability), payload=from_bits(bits))


def warm_up(backends: Backends) -> None:
    """Run each model once. AudioSeal's first forward pass costs ~14 s of one-time
    initialisation; paying it at startup keeps it off user requests."""
    rng = np.random.default_rng(0)
    noise = (rng.standard_normal(ANALYSIS_SAMPLE_RATE * 2) * 0.01).astype(np.float32)
    backends.transcriber.transcribe(noise, "en")
    backends.speaker.similarity(noise, noise)
    marked = backends.watermarker.embed(noise, 22050, 0)
    backends.watermarker.detect(marked, 22050)


def load_real_backends() -> Backends:
    backends = Backends(
        transcriber=WhisperTranscriber(),
        speaker=EcapaSpeakerEncoder(),
        watermarker=AudioSealWatermarker(),
    )
    warm_up(backends)
    return backends
