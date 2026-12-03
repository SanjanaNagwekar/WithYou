"""Audio decoding and encoding. Everything happens in memory or in request-scoped pipes."""

from __future__ import annotations

import io
import subprocess
import tempfile

import numpy as np
import soundfile

ANALYSIS_SAMPLE_RATE = 16000
MAX_INPUT_BYTES = 15 * 1024 * 1024
MAX_SECONDS = 180


class AudioError(ValueError):
    """The upload is not decodable audio, or is outside the accepted limits."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def decode(data: bytes, sample_rate: int | None = ANALYSIS_SAMPLE_RATE) -> tuple[np.ndarray, int]:
    """Decode any ffmpeg-readable audio to mono float32.

    With ``sample_rate=None`` the source rate is kept (used for watermarking, so output
    keeps the provider's rate). Returns ``(samples, rate)``.
    """
    if not data:
        raise AudioError("empty_audio")
    if len(data) > MAX_INPUT_BYTES:
        raise AudioError("audio_too_large")

    # MP4/M4A (e.g. phone recordings) often store their index at the end of the file, which
    # FFmpeg cannot seek to on a pipe, so decode from a request-scoped temporary file
    # (in-memory /tmp on Cloud Run) that is deleted as soon as decoding finishes.
    with tempfile.NamedTemporaryFile(prefix="withyou-", suffix=".audio") as handle:
        handle.write(data)
        handle.flush()
        rate = sample_rate or _probe_rate(data, handle.name)
        try:
            result = subprocess.run(
                [
                    "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
                    "-i", handle.name, "-t", str(MAX_SECONDS),
                    "-ac", "1", "-ar", str(rate), "-f", "f32le", "pipe:1",
                ],
                capture_output=True,
                check=True,
                timeout=60,
            )
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            raise AudioError("undecodable_audio") from error
    samples = np.frombuffer(result.stdout, dtype=np.float32).copy()
    if samples.size == 0:
        raise AudioError("empty_audio")
    return samples, rate


def _probe_rate(data: bytes, path: str) -> int:
    try:
        info = soundfile.info(io.BytesIO(data))
        return int(info.samplerate)
    except Exception:  # noqa: BLE001 - not a soundfile-readable container; fall back to ffprobe
        pass
    try:
        result = subprocess.run(
            [
                "ffprobe", "-v", "error", "-select_streams", "a:0",
                "-show_entries", "stream=sample_rate", "-of", "csv=p=0", path,
            ],
            capture_output=True,
            check=True,
            timeout=30,
        )
        return int(result.stdout.decode().strip().split("\n")[0])
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ValueError) as error:
        raise AudioError("undecodable_audio") from error


def encode_wav(samples: np.ndarray, rate: int) -> bytes:
    """16-bit PCM WAV, the format keepsakes are stored in."""
    buffer = io.BytesIO()
    soundfile.write(buffer, np.clip(samples, -1.0, 1.0), rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def duration_seconds(samples: np.ndarray, rate: int) -> float:
    return float(samples.size) / float(rate)


def resample(samples: np.ndarray, source_rate: int, target_rate: int) -> np.ndarray:
    """Band-limited resampling via torchaudio (sinc interpolation)."""
    if source_rate == target_rate:
        return samples
    import torch
    import torchaudio.functional as functional

    tensor = torch.from_numpy(np.ascontiguousarray(samples, dtype=np.float32))
    return functional.resample(tensor, source_rate, target_rate).numpy()
