import numpy as np
import pytest

from app.audio import AudioError, decode, duration_seconds, encode_wav, resample
from tests.conftest import tone_wav


def test_decode_resamples_to_analysis_rate():
    samples, rate = decode(tone_wav(seconds=2.0, rate=22050))
    assert rate == 16000
    assert abs(duration_seconds(samples, rate) - 2.0) < 0.01


def test_decode_can_keep_source_rate():
    samples, rate = decode(tone_wav(seconds=1.0, rate=22050), sample_rate=None)
    assert rate == 22050 and samples.size == 22050


@pytest.mark.parametrize(("data", "code"), [(b"", "empty_audio"), (b"not audio at all" * 20, "undecodable_audio")])
def test_decode_rejects_bad_input(data, code):
    with pytest.raises(AudioError) as error:
        decode(data)
    assert error.value.code == code


def test_encode_wav_round_trips():
    samples = np.linspace(-0.5, 0.5, 8000, dtype=np.float32)
    decoded, rate = decode(encode_wav(samples, 8000), sample_rate=None)
    assert rate == 8000
    assert np.max(np.abs(decoded - samples)) < 1e-3


def test_resample_changes_length_proportionally():
    assert resample(np.zeros(22050, dtype=np.float32), 22050, 16000).size == 16000
