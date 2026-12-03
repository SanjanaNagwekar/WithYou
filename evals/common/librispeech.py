"""LibriSpeech test-clean (CC BY 4.0) loader for local evaluations.

Reads the Hugging Face parquet export (openslr/librispeech_asr, clean/test) cached under
evals/.cache/. Audio never leaves the machine and is never committed.
"""

from __future__ import annotations

import io
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile

CACHE = Path(__file__).resolve().parents[1] / ".cache" / "librispeech"
PARQUET = CACHE / "test-clean.parquet"
SOURCE_URL = "https://huggingface.co/datasets/openslr/librispeech_asr/resolve/main/clean/test/0000.parquet"


@dataclass(frozen=True)
class Utterance:
    id: str
    speaker: str
    text: str
    audio: np.ndarray  # float32 mono, 16 kHz
    seconds: float


def load() -> list[Utterance]:
    if not PARQUET.exists():
        raise SystemExit(f"Missing {PARQUET}. Download it with:\n  curl -L -o {PARQUET} {SOURCE_URL}")
    import pyarrow.parquet as pq

    table = pq.read_table(PARQUET, columns=["id", "speaker_id", "text", "audio"]).to_pylist()
    utterances = []
    for row in table:
        samples, rate = soundfile.read(io.BytesIO(row["audio"]["bytes"]), dtype="float32")
        if rate != 16000:
            raise SystemExit(f"unexpected sample rate {rate}")
        utterances.append(
            Utterance(
                id=row["id"],
                speaker=str(row["speaker_id"]),
                text=row["text"],
                audio=samples,
                seconds=samples.size / 16000,
            )
        )
    utterances.sort(key=lambda u: u.id)
    return utterances


def by_speaker(utterances: list[Utterance]) -> dict[str, list[Utterance]]:
    grouped: dict[str, list[Utterance]] = {}
    for utterance in utterances:
        grouped.setdefault(utterance.speaker, []).append(utterance)
    return grouped
