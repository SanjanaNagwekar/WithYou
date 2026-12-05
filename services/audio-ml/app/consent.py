"""Consent decision: the right words, said by the right voice, long enough to judge."""

from __future__ import annotations

import os
from dataclasses import dataclass

MIN_CONSENT_SECONDS = 2.0


@dataclass(frozen=True)
class ConsentThresholds:
    transcript: float
    speaker: float

    @classmethod
    def from_environment(cls) -> "ConsentThresholds":
        # Defaults are the operating point chosen in docs/results/phase-1.md.
        return cls(
            transcript=float(os.environ.get("CONSENT_TRANSCRIPT_THRESHOLD", "0.80")),
            speaker=float(os.environ.get("CONSENT_SPEAKER_THRESHOLD", "0.446")),
        )


@dataclass(frozen=True)
class ConsentDecision:
    passed: bool
    transcript_score: float
    speaker_similarity: float
    reasons: list[str]


def decide(
    *,
    transcript_score: float,
    speaker_similarity: float,
    consent_seconds: float,
    heard_any_words: bool,
    thresholds: ConsentThresholds,
) -> ConsentDecision:
    reasons: list[str] = []
    if consent_seconds < MIN_CONSENT_SECONDS:
        reasons.append("too_short")
    if not heard_any_words:
        reasons.append("no_speech")
    elif transcript_score < thresholds.transcript:
        reasons.append("transcript_mismatch")
    if speaker_similarity < thresholds.speaker:
        reasons.append("speaker_mismatch")
    return ConsentDecision(
        passed=not reasons,
        transcript_score=round(transcript_score, 4),
        speaker_similarity=round(speaker_similarity, 4),
        reasons=reasons,
    )
