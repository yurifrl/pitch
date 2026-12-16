"""The HTTP face: the secret, the caps, and the shape of the answer."""

from __future__ import annotations

import io
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient

from pitch.config import Settings
from pitch.service import create_app, load_estimator


def settings(**overrides: object) -> Settings:
    base = Settings(
        secret="s3cret",
        model_path="/models/rmvpe.pt",
        device="cpu",
        max_upload_bytes=4 * 1024 * 1024,
        max_audio_seconds=900.0,
        confidence_threshold=0.03,
        fake_model=True,
        port=8000,
    )
    return Settings(**{**base.__dict__, **overrides})


def client(**overrides: object) -> TestClient:
    """An app with the fake model loaded, which is what a wiring check serves."""
    config = settings(**overrides)
    return TestClient(create_app(config, load_estimator(config)))


def wav_bytes(seconds: float = 1.0, rate: int = 16000) -> bytes:
    frames = int(seconds * rate)
    samples = (0.5 * np.sin(2 * np.pi * 220.0 * np.arange(frames) / rate) * 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.tobytes())
    return buffer.getvalue()


def upload(app: TestClient, body: bytes, secret: str | None = "s3cret"):
    headers = {} if secret is None else {"X-Pitch-Secret": secret}
    return app.post("/pitch", files={"file": ("song.wav", body, "audio/wav")}, headers=headers)


def test_health_names_the_model_and_the_device() -> None:
    response = client().get("/health")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "model_loaded": True,
        "model": "rmvpe",
        "device": "cpu",
    }


def test_health_says_loading_while_there_is_no_model() -> None:
    response = TestClient(create_app(settings())).get("/health")
    assert response.status_code == 503
    assert response.json() == {
        "status": "loading",
        "model_loaded": False,
        "model": "rmvpe",
        "device": None,
    }


@pytest.mark.parametrize("secret", [None, "", "wrong"])
def test_a_request_without_the_right_secret_is_refused(secret: str | None) -> None:
    response = upload(client(), wav_bytes(), secret=secret)
    assert response.status_code == 401
    assert response.json()["detail"] == "missing or wrong X-Pitch-Secret"


def test_a_stranger_s_upload_is_refused_before_any_of_it_is_parsed(monkeypatch: pytest.MonkeyPatch) -> None:
    """The multipart parser spools to disk, so it must not run for a wrong secret."""
    parsed = spy_on_forms(monkeypatch)
    refused = upload(client(), wav_bytes(), secret="wrong")
    too_big = upload(client(max_upload_bytes=1024), wav_bytes())
    assert (refused.status_code, too_big.status_code) == (401, 413)
    assert parsed == []
    # The spy does see a request that is let in, so the empty list means something.
    upload(client(), wav_bytes())
    assert parsed == ["/pitch"]


def test_the_answer_is_the_documented_contract() -> None:
    response = upload(client(), wav_bytes(1.0))
    assert response.status_code == 200
    body = response.json()
    assert body["hop_ms"] == 10
    assert body["model"] == "rmvpe"
    assert body["device"] == "cpu"
    assert body["duration"] == pytest.approx(1.0, abs=0.01)
    assert len(body["frames"]) == 100
    assert all(len(frame) == 2 for frame in body["frames"])
    assert body["seconds_taken"] >= 0.0


def test_an_upload_past_the_size_cap_is_refused_before_it_is_read() -> None:
    response = upload(client(max_upload_bytes=1024), wav_bytes(1.0))
    assert response.status_code == 413
    assert "larger than" in response.json()["detail"]


def test_an_empty_upload_is_refused() -> None:
    response = upload(client(), b"")
    assert response.status_code == 413
    assert response.json()["detail"] == "the upload is empty"


def test_audio_past_the_length_cap_is_a_413_not_a_400() -> None:
    response = upload(client(max_audio_seconds=0.5), wav_bytes(2.0))
    assert response.status_code == 413
    assert "longer than" in response.json()["detail"]


def test_a_file_that_is_not_audio_is_a_400() -> None:
    response = upload(client(), b"definitely not a song")
    assert response.status_code == 400
    assert "ffmpeg" in response.json()["detail"]


def test_pitch_is_a_503_when_no_model_is_loaded() -> None:
    response = upload(TestClient(create_app(settings())), wav_bytes(1.0))
    assert response.status_code == 503
    assert response.json()["detail"] == "the model is not loaded"


def test_health_answers_while_a_song_is_being_measured() -> None:
    """The model works off the loop: a slow song must not look like a dead pod."""
    import threading

    started = threading.Event()
    release = threading.Event()

    class Slow:
        device = "cpu"

        def frames(self, pcm: np.ndarray, threshold: float) -> np.ndarray:
            started.set()
            assert release.wait(10)
            return np.zeros((1, 2), dtype=np.float32)

    app = TestClient(create_app(settings(), Slow()))
    answer: dict[str, int] = {}
    song = threading.Thread(target=lambda: answer.update(code=upload(app, wav_bytes()).status_code))
    song.start()
    try:
        assert started.wait(10)
        assert app.get("/health").status_code == 200
    finally:
        release.set()
        song.join(10)
    assert answer["code"] == 200


def spy_on_forms(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The paths whose multipart body was parsed (and so spooled) by the app."""
    from starlette.requests import Request

    parsed: list[str] = []
    original = Request.form

    def spy(self: Request, *args: object, **kwargs: object):
        parsed.append(self.url.path)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Request, "form", spy)
    return parsed
