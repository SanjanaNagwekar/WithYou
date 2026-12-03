import pytest

from app.consent import ConsentThresholds, decide
from app.payload import WITHYOU_TAG, from_bits, has_withyou_tag, to_bits

T = ConsentThresholds(transcript=0.8, speaker=0.3)


def call(**overrides):
    values = dict(transcript_score=0.95, speaker_similarity=0.6, consent_seconds=5.0, heard_any_words=True)
    values.update(overrides)
    return decide(thresholds=T, **values)


def test_pass():
    decision = call()
    assert decision.passed and decision.reasons == []


@pytest.mark.parametrize(
    ("overrides", "reasons"),
    [
        ({"transcript_score": 0.5}, ["transcript_mismatch"]),
        ({"speaker_similarity": 0.1}, ["speaker_mismatch"]),
        ({"consent_seconds": 1.0}, ["too_short"]),
        ({"heard_any_words": False, "transcript_score": 0.0}, ["no_speech"]),
        ({"transcript_score": 0.1, "speaker_similarity": 0.0}, ["transcript_mismatch", "speaker_mismatch"]),
    ],
)
def test_failure_reasons(overrides, reasons):
    decision = call(**overrides)
    assert not decision.passed
    assert decision.reasons == reasons


def test_thresholds_are_inclusive():
    assert call(transcript_score=0.8, speaker_similarity=0.3).passed


def test_thresholds_from_environment(monkeypatch):
    monkeypatch.setenv("CONSENT_SPEAKER_THRESHOLD", "0.42")
    assert ConsentThresholds.from_environment().speaker == 0.42


def test_payload_round_trip_and_tag():
    payload = (WITHYOU_TAG << 12) | 0x0ABC
    assert from_bits(to_bits(payload)) == payload
    assert to_bits(payload)[:4] == [1, 0, 1, 1]
    assert has_withyou_tag(payload)
    assert not has_withyou_tag(0x0ABC)
    with pytest.raises(ValueError):
        to_bits(1 << 16)
