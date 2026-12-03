"""Consent-threshold calibration (Phase 1).

Speaker check: ECAPA cosine similarity between a ~20 s "voice sample" (concatenated
utterances, like a profile's reference recording) and a 3-12 s trial clip (like a consent
recording). Genuine = same LibriSpeech speaker; impostor = every other speaker.

Words check: faster-whisper transcript of each trial vs (a) its own text (genuine) and
(b) a different sentence by the same speaker (replay: the right voice saying the wrong words).

Also scores the private benchmark speakers (S01-S04, enrollment vs reference) at the chosen
thresholds; only aggregate numbers are written.

Run: AUDIO_ML_MODEL_DIR=services/audio-ml/.models HF_HUB_OFFLINE=1 \
     services/audio-ml/.venv/bin/python -m evals.consent.calibrate
"""

from __future__ import annotations

import json
import os
import platform
import random
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "services" / "audio-ml"))

from app.audio import decode  # noqa: E402
from app.models import EcapaSpeakerEncoder, WhisperTranscriber  # noqa: E402
from app.text import normalize, phrase_match_score  # noqa: E402
from evals.common.librispeech import by_speaker, load  # noqa: E402

REFERENCE_SECONDS = 20.0
TRIALS_PER_SPEAKER = 10
TRIAL_MIN_S, TRIAL_MAX_S = 3.0, 12.0
TARGET_FAR = 0.001  # at most 1 in 1,000 impostor trials accepted by the voice check
RESULTS = ROOT / "evals" / "consent" / "results.json"
PLOT = ROOT / "docs" / "results" / "assets" / "phase-1-consent-roc.png"
PRIVATE = ROOT / "benchmarks" / "private" / "audio"
CONSENT_STATEMENT_WORDS = len(normalize("I am the speaker and I consent to having my voice preserved."))


def roc(genuine: np.ndarray, impostor: np.ndarray) -> dict:
    thresholds = np.unique(np.concatenate([genuine, impostor, [-1.0, 1.0]]))
    far = np.array([(impostor >= t).mean() for t in thresholds])
    frr = np.array([(genuine < t).mean() for t in thresholds])
    index = int(np.argmin(np.abs(far - frr)))
    eer = float((far[index] + frr[index]) / 2)
    feasible = np.where(far <= TARGET_FAR)[0]
    operating = int(feasible[np.argmin(frr[feasible])])
    return {
        "thresholds": thresholds,
        "far": far,
        "frr": frr,
        "eer": eer,
        "eer_threshold": float(thresholds[index]),
        "operating_threshold": float(thresholds[operating]),
        "operating_far": float(far[operating]),
        "operating_frr": float(frr[operating]),
    }


def rate_at(values: np.ndarray, threshold: float, accept: bool) -> float:
    return float((values >= threshold).mean() if accept else (values < threshold).mean())


SCORE_CACHE = ROOT / "evals" / ".cache" / "consent-scores.json"


def main() -> None:
    random.seed(0)
    started = time.time()
    encoder = EcapaSpeakerEncoder()
    transcriber = WhisperTranscriber()
    if SCORE_CACHE.exists() and "--rescore" not in sys.argv:
        cached = json.loads(SCORE_CACHE.read_text())
    else:
        cached = compute_scores(encoder, transcriber)
        SCORE_CACHE.write_text(json.dumps(cached))
    genuine, impostor, hardest = cached["genuine"], cached["impostor"], cached["hardest"]
    words_genuine, words_replay = cached["words_genuine"], cached["words_replay"]
    asr_seconds, reference_count, trial_count = cached["asr_seconds"], cached["speakers"], cached["trials"]
    finish(encoder, transcriber, started, genuine, impostor, hardest, words_genuine, words_replay, asr_seconds, reference_count, trial_count)


def compute_scores(encoder: EcapaSpeakerEncoder, transcriber: WhisperTranscriber) -> dict:
    speakers = by_speaker(load())

    references: dict[str, np.ndarray] = {}
    trials: list[tuple[str, object]] = []
    for speaker, utterances in sorted(speakers.items()):
        chosen, total = [], 0.0
        for utterance in utterances:
            if total >= REFERENCE_SECONDS:
                break
            chosen.append(utterance)
            total += utterance.seconds
        references[speaker] = np.concatenate([u.audio for u in chosen])
        remaining = [u for u in utterances if u not in chosen and TRIAL_MIN_S <= u.seconds <= TRIAL_MAX_S]
        trials += [(speaker, u) for u in remaining[:TRIALS_PER_SPEAKER]]

    with_embeddings = {s: encoder._embed(a) for s, a in references.items()}
    import torch

    genuine, impostor, hardest = [], [], []
    words_genuine, words_replay = [], []
    asr_seconds = []
    for speaker, trial in trials:
        embedding = encoder._embed(trial.audio)
        scores = {
            s: float(torch.nn.functional.cosine_similarity(embedding, e, dim=0).item())
            for s, e in with_embeddings.items()
        }
        genuine.append(scores[speaker])
        others = [v for s, v in scores.items() if s != speaker]
        impostor.extend(others)
        hardest.append(max(others))

        t0 = time.perf_counter()
        heard = transcriber.transcribe(trial.audio, "en").text
        asr_seconds.append(time.perf_counter() - t0)
        words_genuine.append(phrase_match_score(trial.text, heard))
        other_sentences = [u for u in speakers[speaker] if u.id != trial.id]
        words_replay.append(phrase_match_score(random.choice(other_sentences).text, heard))

    return {
        "genuine": genuine, "impostor": impostor, "hardest": hardest,
        "words_genuine": words_genuine, "words_replay": words_replay,
        "asr_seconds": asr_seconds, "speakers": len(references), "trials": len(trials),
    }


def finish(encoder, transcriber, started, genuine, impostor, hardest, words_genuine, words_replay, asr_seconds, reference_count, trial_count) -> None:
    genuine_a, impostor_a, hardest_a = map(np.array, (genuine, impostor, hardest))
    words_genuine_a, words_replay_a = np.array(words_genuine), np.array(words_replay)
    voice = roc(genuine_a, impostor_a)
    words = roc(words_genuine_a, words_replay_a)

    # Transcript threshold: fixed at 0.80 if it rejects every replay; report the measured rates.
    transcript_threshold = 0.80
    speaker_threshold = round(voice["operating_threshold"], 3)
    combined_frr = float(
        np.mean((genuine_a < speaker_threshold) | (words_genuine_a < transcript_threshold))
    )
    phrase_words = CONSENT_STATEMENT_WORDS + 4
    statement_only_score = CONSENT_STATEMENT_WORDS / phrase_words

    private = score_private(encoder, speaker_threshold)

    summary = {
        "dataset": "LibriSpeech test-clean (CC BY 4.0), Hugging Face parquet export",
        "speakers": reference_count,
        "reference_seconds_target": REFERENCE_SECONDS,
        "trials": trial_count,
        "genuine_pairs": int(genuine_a.size),
        "impostor_pairs": int(impostor_a.size),
        "speaker_model": encoder.version,
        "asr_model": transcriber.version,
        "speaker": {
            "eer": round(voice["eer"], 4),
            "eer_threshold": round(voice["eer_threshold"], 4),
            "target_far": TARGET_FAR,
            "operating_threshold": speaker_threshold,
            "far_at_operating": round(rate_at(impostor_a, speaker_threshold, True), 5),
            "frr_at_operating": round(rate_at(genuine_a, speaker_threshold, False), 4),
            "hardest_impostor_accept_rate": round(rate_at(hardest_a, speaker_threshold, True), 4),
            "genuine_median": round(float(np.median(genuine_a)), 4),
            "impostor_median": round(float(np.median(impostor_a)), 4),
            "impostor_p999": round(float(np.quantile(impostor_a, 0.999)), 4),
            "far_at_0.30": round(rate_at(impostor_a, 0.30, True), 5),
            "frr_at_0.30": round(rate_at(genuine_a, 0.30, False), 4),
        },
        "words": {
            "threshold": transcript_threshold,
            "genuine_reject_rate": round(rate_at(words_genuine_a, transcript_threshold, False), 4),
            "replay_accept_rate": round(rate_at(words_replay_a, transcript_threshold, True), 4),
            "eer": round(words["eer"], 4),
            "genuine_median": round(float(np.median(words_genuine_a)), 4),
            "replay_max": round(float(words_replay_a.max()), 4),
            "statement_without_random_words_score": round(statement_only_score, 4),
        },
        "combined_genuine_reject_rate": round(combined_frr, 4),
        "asr_seconds_per_trial_median": round(float(np.median(asr_seconds)), 3),
        "private_benchmark_speakers": private,
        "machine": f"{platform.machine()} {platform.system()} (local CPU, not Cloud Run)",
        "runtime_seconds": round(time.time() - started, 1),
    }
    RESULTS.write_text(json.dumps(summary, indent=2) + "\n")
    plot(voice, words, speaker_threshold)
    print(json.dumps(summary, indent=2))


def score_private(encoder: EcapaSpeakerEncoder, threshold: float) -> dict:
    """Aggregate-only check on the private benchmark speakers (never committed)."""
    speakers = sorted({p.name.split("_")[0] for p in PRIVATE.glob("S*_*.m4a")}) if PRIVATE.exists() else []
    if not speakers:
        return {"available": False}
    import torch

    load_clip = lambda path: encoder._embed(decode(path.read_bytes())[0])  # noqa: E731
    enroll = {s: load_clip(PRIVATE / f"{s}_enrollment.m4a") for s in speakers}
    reference = {s: load_clip(PRIVATE / f"{s}_reference.m4a") for s in speakers}
    genuine, impostor = [], []
    for a in speakers:
        for b in speakers:
            score = float(torch.nn.functional.cosine_similarity(enroll[a], reference[b], dim=0).item())
            (genuine if a == b else impostor).append(score)
    return {
        "available": True,
        "speakers": len(speakers),
        "genuine_pairs": len(genuine),
        "impostor_pairs": len(impostor),
        "genuine_accepted": int(sum(s >= threshold for s in genuine)),
        "impostor_accepted": int(sum(s >= threshold for s in impostor)),
        "genuine_min": round(min(genuine), 3),
        "impostor_max": round(max(impostor), 3),
    }


def plot(voice: dict, words: dict, speaker_threshold: float) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    PLOT.parent.mkdir(parents=True, exist_ok=True)
    figure, (left, right) = plt.subplots(1, 2, figsize=(10, 4.2), dpi=150)
    left.plot(voice["far"], 1 - voice["frr"], color="#465c46", lw=2)
    left.set_xscale("log")
    left.set_xlim(1e-4, 1)
    left.set_ylim(0.5, 1.005)
    left.axvline(TARGET_FAR, color="#b07d3a", ls="--", lw=1)
    left.set_xlabel("False-accept rate (impostor voice), log scale")
    left.set_ylabel("True-accept rate (same speaker)")
    left.set_title(f"Voice check (ECAPA): EER {voice['eer'] * 100:.2f}%\noperating threshold {speaker_threshold:.3f}")
    left.grid(alpha=0.3)
    thresholds = words["thresholds"]
    right.plot(thresholds, words["frr"], label="genuine rejected", color="#465c46", lw=2)
    right.plot(thresholds, words["far"], label="replay accepted", color="#b07d3a", lw=2)
    right.axvline(0.80, color="#777", ls="--", lw=1)
    right.set_xlim(0, 1)
    right.set_xlabel("Transcript match threshold (1 - WER)")
    right.set_ylabel("Rate")
    right.set_title("Words check (faster-whisper): genuine vs replay")
    right.legend(loc="center left")
    right.grid(alpha=0.3)
    figure.tight_layout()
    figure.savefig(PLOT)


if __name__ == "__main__":
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    main()
