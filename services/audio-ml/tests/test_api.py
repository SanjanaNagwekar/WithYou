import json

from app.logging_setup import JsonFormatter

from tests.conftest import as_file, tone_wav

PHRASE = "I am the speaker and I consent to having my voice preserved. Harbor lantern maple violet."


def test_health(client):
    body = client.get("/v1/health").json()
    assert body["status"] == "ok" and body["api_version"] == "1"


def test_transcribe(client, wav):
    response = client.post("/v1/transcribe", files={"audio": as_file(wav)}, data={"language": "en"})
    assert response.status_code == 200
    body = response.json()
    assert body["language"] == "en" and body["segments"] and body["duration_s"] > 2.9


def test_speaker_similarity(client, wav):
    response = client.post("/v1/speaker/similarity", files={"audio_a": as_file(wav), "audio_b": as_file(wav)})
    assert response.json()["similarity"] == 0.71


def test_consent_pass_does_not_return_transcript(client, wav):
    response = client.post(
        "/v1/consent/verify",
        files={"consent_audio": as_file(wav), "reference_audio": as_file(wav)},
        data={"expected_phrase": PHRASE},
    )
    body = response.json()
    assert body["passed"] is True and body["reasons"] == []
    assert body["transcript_score"] == 1.0
    assert "transcript" not in body and "text" not in body


def test_consent_fails_for_wrong_words_and_voice(client, backends, wav):
    backends.transcriber.text = "a completely different sentence"
    backends.speaker.value = 0.05
    body = client.post(
        "/v1/consent/verify",
        files={"consent_audio": as_file(wav), "reference_audio": as_file(wav)},
        data={"expected_phrase": PHRASE},
    ).json()
    assert body["passed"] is False
    assert body["reasons"] == ["transcript_mismatch", "speaker_mismatch"]


def test_consent_rejects_too_short_clip(client, wav):
    body = client.post(
        "/v1/consent/verify",
        files={"consent_audio": as_file(tone_wav(seconds=1.0)), "reference_audio": as_file(wav)},
        data={"expected_phrase": PHRASE},
    ).json()
    assert "too_short" in body["reasons"]


def test_embed_returns_wav_and_metadata_then_detect(client, wav):
    payload = 0xB123
    embedded = client.post("/v1/watermark/embed", files={"audio": as_file(wav)}, data={"payload": str(payload)})
    assert embedded.status_code == 200
    assert embedded.headers["content-type"] == "audio/wav"
    assert embedded.content[:4] == b"RIFF"
    assert embedded.headers["x-watermark-model"] == "fake-audioseal"
    assert float(embedded.headers["x-watermark-detection-score"]) > 0.9
    assert embedded.headers["x-watermark-payload-match"] == "1"

    detected = client.post("/v1/watermark/detect", files={"audio": as_file(embedded.content)}).json()
    assert detected == {"detected": True, "probability": 0.99, "payload": payload, "withyou": True, "model": "fake-audioseal"}


def test_detect_clean_audio(client):
    body = client.post("/v1/watermark/detect", files={"audio": as_file(tone_wav(seconds=2.5))}).json()
    assert body["detected"] is False and body["payload"] is None and body["withyou"] is False


def test_embed_rejects_out_of_range_payload(client, wav):
    assert client.post("/v1/watermark/embed", files={"audio": as_file(wav)}, data={"payload": "70000"}).status_code == 422


def test_undecodable_audio_is_422_with_code(client):
    response = client.post("/v1/transcribe", files={"audio": as_file(b"garbage" * 50)})
    assert response.status_code == 422 and response.json() == {"error": "undecodable_audio"}


def test_logs_never_contain_phrase_or_transcript(client, wav, caplog):
    caplog.set_level("INFO", logger="audio_ml")
    client.post(
        "/v1/consent/verify",
        files={"consent_audio": as_file(wav), "reference_audio": as_file(wav)},
        data={"expected_phrase": PHRASE},
    )
    formatter = JsonFormatter()
    lines = [json.loads(formatter.format(record)) for record in caplog.records if record.name == "audio_ml"]
    output = "\n".join(json.dumps(line) for line in lines)
    assert lines and lines[-1]["route"] == "/v1/consent/verify" and lines[-1]["outcome"] == "passed"
    assert "lantern" not in output.lower() and "consent to having" not in output.lower()
