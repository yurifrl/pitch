"""The HTTP face: health, the secret, the caps, one cover at a time, the MP3."""

from __future__ import annotations

import io
import threading
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient
from songcore.audio import decode_to_pcm

from piano.config import Settings
from piano.pianist import SAMPLE_RATE, PianoError, PianoUnavailable
from piano.service import create_app, load_pianist


def settings(**overrides: object) -> Settings:
    base = Settings(
        secret="s3cret",
        model_path="/models/pop2piano",
        soundfont_path="/models/piano.sf2",
        composer="composer7",
        device="cpu",
        max_upload_bytes=4 * 1024 * 1024,
        max_audio_seconds=900.0,
        fake_model=True,
        host="0.0.0.0",
        port=8000,
    )
    return Settings(**{**base.__dict__, **overrides})


class Tone:
    """A piano that plays a steady tone, so the encoder has something to keep."""

    device = "cpu"
    composer = "composer7"

    def __init__(self) -> None:
        self.heard: list[int] = []

    def cover(self, pcm: np.ndarray) -> np.ndarray:
        self.heard.append(len(pcm))
        times = np.arange(len(pcm), dtype=np.float32) / SAMPLE_RATE
        wave_ = (0.2 * np.sin(2 * np.pi * 261.63 * times)).astype(np.float32)
        return np.stack([wave_, wave_], axis=1)


def client(player: object = "fake", **overrides: object) -> TestClient:
    config = settings(**overrides)
    return TestClient(create_app(config, load_pianist(config) if player == "fake" else player))  # type: ignore[arg-type]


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
    headers = {} if secret is None else {"X-Piano-Secret": secret}
    return app.post("/piano", files={"file": ("song.wav", body, "audio/wav")}, headers=headers)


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


def test_health_names_the_model_the_composer_and_the_device() -> None:
    response = client(Tone()).get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "model": "pop2piano", "composer": "composer7", "device": "cpu"}


def test_health_is_unready_without_the_model_and_says_why() -> None:
    """Playing is this service's whole job, so a pod without the model is not ready."""
    response = client(PianoUnavailable("no Pop2Piano model at /nowhere")).get("/health")
    assert response.status_code == 503
    assert response.json() == {
        "status": "unavailable",
        "detail": "the piano model is not available: no Pop2Piano model at /nowhere",
    }
    nothing = TestClient(create_app(settings())).get("/health")
    assert nothing.status_code == 503
    assert nothing.json() == {"status": "unavailable", "detail": "the piano model is not loaded"}


@pytest.mark.parametrize("secret", [None, "", "wrong"])
def test_a_request_without_the_right_secret_is_refused(secret: str | None) -> None:
    response = upload(client(), wav_bytes(), secret=secret)
    assert response.status_code == 401
    assert response.json() == {"detail": "missing or wrong X-Piano-Secret"}


def test_the_note_service_s_header_is_not_this_one() -> None:
    response = client().post("/piano", files={"file": ("s.wav", wav_bytes())}, headers={"X-Pitch-Secret": "s3cret"})
    assert response.status_code == 401


def test_a_stranger_s_upload_is_refused_before_any_of_it_is_parsed(monkeypatch: pytest.MonkeyPatch) -> None:
    parsed = spy_on_forms(monkeypatch)
    refused = upload(client(), wav_bytes(), secret="wrong")
    too_big = upload(client(max_upload_bytes=1024), wav_bytes())
    assert (refused.status_code, too_big.status_code) == (401, 413)
    assert parsed == []
    upload(client(), wav_bytes())
    assert parsed == ["/piano"]


def test_a_stranger_does_not_learn_the_piano_is_missing() -> None:
    assert upload(client(PianoUnavailable("x")), wav_bytes(), secret="wrong").status_code == 401


@pytest.mark.parametrize("seconds", [1.0, 2.37])
def test_the_cover_is_an_mp3_exactly_as_long_as_the_song(seconds: float) -> None:
    player = Tone()
    response = upload(client(player), wav_bytes(seconds))
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.headers["x-model"] == "pop2piano/composer7"
    assert float(response.headers["x-duration"]) == pytest.approx(seconds, abs=0.001)
    assert float(response.headers["x-seconds-taken"]) >= 0.0
    # The model hears the song at the beat tracker's rate, whatever it came in at.
    assert player.heard == [pytest.approx(seconds * SAMPLE_RATE, abs=2)]
    back = decode_to_pcm(response.content, max_seconds=60.0, sample_rate=SAMPLE_RATE)
    assert len(back) == player.heard[0], "to the sample, so it lines up under the video"
    assert float(np.sqrt(np.mean(back**2))) > 0.01, "the tone should survive the encode"


def test_the_fake_piano_answers_silence_of_the_right_length() -> None:
    response = upload(client(), wav_bytes(1.5))
    assert response.status_code == 200
    back = decode_to_pcm(response.content, max_seconds=60.0, sample_rate=SAMPLE_RATE)
    assert len(back) / SAMPLE_RATE == pytest.approx(1.5, abs=0.01)
    assert float(np.max(np.abs(back))) < 1e-3


def test_the_caps_hold() -> None:
    assert upload(client(Tone(), max_audio_seconds=0.5), wav_bytes(2.0)).status_code == 413
    assert upload(client(Tone()), b"").json() == {"detail": "the upload is empty"}
    response = upload(client(Tone()), b"definitely not a song")
    assert response.status_code == 400
    assert "ffmpeg" in response.json()["detail"]


def test_without_a_model_the_song_is_refused_with_the_reason_before_it_is_parsed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    parsed = spy_on_forms(monkeypatch)
    response = upload(client(PianoUnavailable("no soundfont at /x.sf2")), wav_bytes())
    assert response.status_code == 503
    assert response.json() == {"detail": "the piano model is not available: no soundfont at /x.sf2"}
    loading = upload(TestClient(create_app(settings())), wav_bytes())
    assert loading.json() == {"detail": "the piano model is not loaded"}
    assert parsed == []


def test_a_song_the_model_cannot_arrange_is_a_422_and_frees_the_piano() -> None:
    class Lost(Tone):
        def cover(self, pcm: np.ndarray) -> np.ndarray:
            raise PianoError("could not find the song's beats: no beats")

    app = client(Lost())
    first = upload(app, wav_bytes())
    assert first.status_code == 422
    assert first.json() == {"detail": "could not find the song's beats: no beats"}
    assert upload(app, wav_bytes()).status_code == 422


def test_an_unexpected_model_failure_is_a_500_with_a_detail_and_frees_the_piano() -> None:
    class Broken(Tone):
        def cover(self, pcm: np.ndarray) -> np.ndarray:
            raise RuntimeError("out of memory")

    app = client(Broken())
    response = upload(app, wav_bytes())
    assert response.status_code == 500
    assert response.json() == {"detail": "the cover failed: RuntimeError: out of memory"}
    # The lock was released: the next song is not turned away as busy.
    assert upload(app, wav_bytes()).json() == response.json()


def test_an_encoder_failure_is_a_500(monkeypatch: pytest.MonkeyPatch) -> None:
    from songcore.audio import AudioError

    from piano import service

    def broken(*_args: object, **_kwargs: object) -> bytes:
        raise AudioError("ffmpeg could not encode the MP3: boom")

    monkeypatch.setattr(service, "encode_mp3", broken)
    response = upload(client(Tone()), wav_bytes())
    assert response.status_code == 500
    assert response.json() == {"detail": "ffmpeg could not encode the MP3: boom"}


def test_one_cover_at_a_time_and_the_second_is_turned_away_unread(monkeypatch: pytest.MonkeyPatch) -> None:
    """The work cannot be cancelled, so songs must not pile up behind it."""
    started = threading.Event()
    release = threading.Event()

    class Slow(Tone):
        def cover(self, pcm: np.ndarray) -> np.ndarray:
            started.set()
            assert release.wait(10)
            return super().cover(pcm)

    app = client(Slow())
    answer: dict[str, int] = {}
    first = threading.Thread(target=lambda: answer.update(code=upload(app, wav_bytes()).status_code))
    first.start()
    try:
        assert started.wait(10)
        parsed = spy_on_forms(monkeypatch)
        busy = upload(app, wav_bytes())
        assert busy.status_code == 503
        assert busy.json() == {"detail": "the piano is busy with another song; try again later"}
        assert parsed == []
        # A stranger is told nothing about it, and /health keeps answering.
        assert upload(app, wav_bytes(), secret="wrong").status_code == 401
        assert app.get("/health").status_code == 200
    finally:
        release.set()
        first.join(10)
    assert answer["code"] == 200
    # Free again once the first song is done.
    assert upload(app, wav_bytes()).status_code == 200


def test_a_broken_snapshot_is_unavailable_not_a_crash(tmp_path) -> None:
    (tmp_path / "config.json").write_text("{ this is not json")
    font = tmp_path / "piano.sf2"
    font.write_bytes(b"not a soundfont")
    player = load_pianist(settings(fake_model=False, model_path=str(tmp_path), soundfont_path=str(font)))
    assert isinstance(player, PianoUnavailable)
    assert "the piano model did not load" in str(player)
    assert client(player).get("/health").status_code == 503


def test_a_real_setup_without_its_files_is_unavailable() -> None:
    player = load_pianist(settings(fake_model=False, model_path="/nowhere/pop2piano"))
    assert isinstance(player, PianoUnavailable)
    assert "no Pop2Piano model at /nowhere/pop2piano" in str(player)
