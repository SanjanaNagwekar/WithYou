"""AudioSeal watermark robustness (Phase 1).

Takes LibriSpeech test-clean utterances, upsamples them to 44.1 kHz (Cartesia's keepsake
format), watermarks them through the same code path the service uses (16 kHz embedding,
residual resampled back, 16-bit WAV), applies common transformations, and measures:

- detection rate (detector probability >= 0.5) on watermarked audio,
- exact 16-bit payload recovery and WithYou-tag recognition,
- false-positive rate on the same clips without a watermark.

Run: AUDIO_ML_MODEL_DIR=services/audio-ml/.models HF_HUB_OFFLINE=1 \
     services/audio-ml/.venv/bin/python -m evals.watermark.robustness
"""

from __future__ import annotations

import json
import platform
import random
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services" / "audio-ml"))

from app.audio import decode, encode_wav, resample  # noqa: E402
from app.models import DETECTION_THRESHOLD, AudioSealWatermarker  # noqa: E402
from app.payload import TAG_SHIFT, WITHYOU_TAG, has_withyou_tag, to_bits  # noqa: E402
from evals.common.librispeech import by_speaker, load  # noqa: E402

RATE = 44100
CLIPS_PER_SPEAKER = 5
RESULTS = ROOT / "evals" / "watermark" / "results.json"


def ffmpeg(wav: bytes, args: list[str], fmt: str) -> bytes:
    encoded = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", "pipe:0", *args, "-f", fmt, "pipe:1"],
        input=wav, capture_output=True, check=True,
    ).stdout
    return encoded


def add_noise(samples: np.ndarray, snr_db: float, rng: np.random.Generator) -> np.ndarray:
    power = float(np.mean(samples**2)) or 1e-9
    noise = rng.standard_normal(samples.size).astype(np.float32) * np.sqrt(power / 10 ** (snr_db / 10))
    return np.clip(samples + noise, -1, 1)


def attacks(rng: np.random.Generator):
    """Each attack maps a stored 44.1 kHz WAV (bytes) to (samples, rate) the detector sees."""
    as_is = lambda wav: decode(wav, sample_rate=None)  # noqa: E731
    return {
        "none (stored WAV)": as_is,
        "MP3 128 kbps": lambda wav: decode(ffmpeg(wav, ["-c:a", "libmp3lame", "-b:a", "128k"], "mp3"), sample_rate=None),
        "MP3 64 kbps": lambda wav: decode(ffmpeg(wav, ["-c:a", "libmp3lame", "-b:a", "64k"], "mp3"), sample_rate=None),
        "Opus 32 kbps": lambda wav: decode(ffmpeg(wav, ["-c:a", "libopus", "-b:a", "32k"], "ogg"), sample_rate=None),
        "Resample to 16 kHz": lambda wav: decode(wav, sample_rate=16000),
        "White noise, SNR 20 dB": lambda wav: (add_noise(as_is(wav)[0], 20, rng), RATE),
        "White noise, SNR 10 dB": lambda wav: (add_noise(as_is(wav)[0], 10, rng), RATE),
        "Speed +5% (tempo)": lambda wav: decode(ffmpeg(wav, ["-filter:a", "atempo=1.05"], "wav"), sample_rate=None),
        "Speed -5% (tempo)": lambda wav: decode(ffmpeg(wav, ["-filter:a", "atempo=0.95"], "wav"), sample_rate=None),
        "Speed +5% (resample, pitch shifts)": lambda wav: decode(
            ffmpeg(wav, ["-filter:a", f"asetrate={int(RATE * 1.05)},aresample={RATE}"], "wav"), sample_rate=None
        ),
        "Trim to a 3 s excerpt": lambda wav: _trim(as_is(wav)),
    }


def _trim(decoded: tuple[np.ndarray, int]) -> tuple[np.ndarray, int]:
    samples, rate = decoded
    start = samples.size // 4
    return samples[start : start + 3 * rate], rate


def main() -> None:
    started = time.time()
    rng = np.random.default_rng(0)
    random.seed(0)
    speakers = by_speaker(load())
    clips = []
    for _, utterances in sorted(speakers.items()):
        eligible = [u for u in utterances if 4.0 <= u.seconds <= 15.0]
        clips += eligible[:CLIPS_PER_SPEAKER]

    watermarker = AudioSealWatermarker()
    marked, clean, payloads, embed_seconds, embed_scores = [], [], [], [], []
    for clip in clips:
        source = resample(clip.audio, 16000, RATE)
        payload = (WITHYOU_TAG << TAG_SHIFT) | random.getrandbits(12)
        t0 = time.perf_counter()
        wav = encode_wav(watermarker.embed(source, RATE, payload), RATE)
        embed_seconds.append(time.perf_counter() - t0)
        stored, _ = decode(wav, sample_rate=None)
        embed_scores.append(watermarker.detect(stored, RATE).probability)
        marked.append(wav)
        clean.append(encode_wav(source, RATE))
        payloads.append(payload)

    rows = []
    for name, attack in attacks(rng).items():
        detected = exact = tagged = false_positive = false_tag = 0
        bit_accuracy, probabilities = [], []
        for wav, original, payload in zip(marked, clean, payloads):
            samples, rate = attack(wav)
            detection = watermarker.detect(samples, rate)
            probabilities.append(detection.probability)
            hit = detection.probability >= DETECTION_THRESHOLD
            detected += hit
            exact += hit and detection.payload == payload
            tagged += hit and has_withyou_tag(detection.payload)
            bit_accuracy.append(np.mean(np.array(to_bits(detection.payload)) == np.array(to_bits(payload))))

            clean_samples, clean_rate = attack(original)
            clean_detection = watermarker.detect(clean_samples, clean_rate)
            clean_hit = clean_detection.probability >= DETECTION_THRESHOLD
            false_positive += clean_hit
            false_tag += clean_hit and has_withyou_tag(clean_detection.payload)
        n = len(marked)
        rows.append({
            "attack": name,
            "detection_rate": round(detected / n, 4),
            "withyou_tag_rate": round(tagged / n, 4),
            "exact_payload_rate": round(exact / n, 4),
            "bit_accuracy": round(float(np.mean(bit_accuracy)), 4),
            "median_probability": round(float(np.median(probabilities)), 4),
            "false_positive_rate": round(false_positive / n, 4),
            "false_withyou_rate": round(false_tag / n, 4),
        })
        print(json.dumps(rows[-1]))

    summary = {
        "dataset": "LibriSpeech test-clean (CC BY 4.0), upsampled to 44.1 kHz",
        "clips": len(marked),
        "speakers": len(speakers),
        "total_seconds": round(sum(c.seconds for c in clips), 1),
        "model": watermarker.version,
        "detection_threshold": DETECTION_THRESHOLD,
        "embed_seconds_median": round(float(np.median(embed_seconds)), 3),
        "embed_detection_score_min": round(float(np.min(embed_scores)), 4),
        "rows": rows,
        "machine": f"{platform.machine()} {platform.system()} (local CPU, not Cloud Run)",
        "runtime_seconds": round(time.time() - started, 1),
    }
    RESULTS.write_text(json.dumps(summary, indent=2) + "\n")


if __name__ == "__main__":
    main()
