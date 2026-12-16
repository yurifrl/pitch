"""The HTTP face: the secret, the caps, and the shape of the answer."""

from __future__ import annotations

import io
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient

from pitch import piano
from pitch.audio import decode_to_pcm
from pitch.config import Settings
from pitch.piano import PianoError, PianoUnavailable
from pitch.service import create_app, load_estimator, load_pianist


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
        piano_model_path="/models/pop2piano",
        piano_soundfont_path="/models/piano.sf2",
        piano_composer="composer7",
    )
    return Settings(**{**base.__dict__, **overrides})


def client(**overrides: object) -> TestClient:
    """An app with the fake models loaded, which is what a wiring check serves."""
    config = settings(**overrides)
    return TestClient(create_app(config, load_estimator(config), load_pianist(config)))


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


def upload(app: TestClient, body: bytes, secret: str | None = "s3cret", route: str = "/pitch"):
    headers = {} if secret is None else {"X-Pitch-Secret": secret}
    return app.post(route, files={"file": ("song.wav", body, "audio/wav")}, headers=headers)


def test_health_names_the_model_and_the_device() -> None:
    response = client().get("/health")
    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "model_loaded": True,
        "model": "rmvpe",
        "device": "cpu",
        "piano": {"available": True, "model": "pop2piano", "composer": "fake", "device": "cpu"},
    }


def test_health_says_loading_while_there_is_no_model() -> None:
    response = TestClient(create_app(settings())).get("/health")
    assert response.status_code == 503
    assert response.json() == {
        "status": "loading",
        "model_loaded": False,
        "model": "rmvpe",
        "device": None,
        "piano": {"available": False, "model": "pop2piano", "detail": "not loaded"},
    }


def test_health_stays_ok_without_the_piano_and_says_why() -> None:
    """The pod still measures pitch, so a missing piano must not make it unready."""
    config = settings()
    app = create_app(config, load_estimator(config), PianoUnavailable("no Pop2Piano model at /nowhere"))
    response = TestClient(app).get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"
    assert response.json()["piano"] == {
        "available": False,
        "model": "pop2piano",
        "detail": "no Pop2Piano model at /nowhere",
    }


@pytest.mark.parametrize("route", ["/pitch", "/piano"])
@pytest.mark.parametrize("secret", [None, "", "wrong"])
def test_a_request_without_the_right_secret_is_refused(secret: str | None, route: str) -> None:
    response = upload(client(), wav_bytes(), secret=secret, route=route)
    assert response.status_code == 401
    assert response.json()["detail"] == "missing or wrong X-Pitch-Secret"


@pytest.mark.parametrize("route", ["/pitch", "/piano"])
def test_a_stranger_s_upload_is_refused_before_any_of_it_is_parsed(
    route: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The multipart parser spools to disk, so it must not run for a wrong secret."""
    parsed = spy_on_forms(monkeypatch)
    refused = upload(client(), wav_bytes(), secret="wrong", route=route)
    too_big = upload(client(max_upload_bytes=1024), wav_bytes(), route=route)
    assert (refused.status_code, too_big.status_code) == (401, 413)
    assert parsed == []
    # The spy does see a request that is let in, so the empty list means something.
    upload(client(), wav_bytes(), route=route)
    assert parsed == [route]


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


class Tone:
    """A piano that plays a steady tone, so the encoder has something to keep."""

    device = "cpu"
    composer = "composer7"

    def __init__(self) -> None:
        self.heard: list[int] = []

    def cover(self, pcm: np.ndarray) -> np.ndarray:
        self.heard.append(len(pcm))
        times = np.arange(len(pcm), dtype=np.float32) / piano.SAMPLE_RATE
        wave = (0.2 * np.sin(2 * np.pi * 261.63 * times)).astype(np.float32)
        return np.stack([wave, wave], axis=1)


def piano_client(player: object, **overrides: object) -> TestClient:
    config = settings(**overrides)
    return TestClient(create_app(config, load_estimator(config), player))


@pytest.mark.parametrize("seconds", [1.0, 2.37])
def test_the_piano_is_an_mp3_exactly_as_long_as_the_song(seconds: float) -> None:
    player = Tone()
    response = upload(piano_client(player), wav_bytes(seconds), route="/piano")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.headers["x-model"] == "pop2piano/composer7"
    assert float(response.headers["x-duration"]) == pytest.approx(seconds, abs=0.001)
    assert float(response.headers["x-seconds-taken"]) >= 0.0
    # The model hears the song at the beat tracker's rate, whatever it came in at.
    assert player.heard == [pytest.approx(seconds * piano.SAMPLE_RATE, abs=2)]
    back = decode_to_pcm(response.content, max_seconds=60.0, sample_rate=piano.SAMPLE_RATE)
    assert len(back) == player.heard[0], "to the sample, so it lines up under the video"
    assert float(np.sqrt(np.mean(back**2))) > 0.01, "the tone should survive the encode"


def test_the_fake_piano_answers_silence_of_the_right_length() -> None:
    response = upload(client(), wav_bytes(1.5), route="/piano")
    assert response.status_code == 200
    back = decode_to_pcm(response.content, max_seconds=60.0, sample_rate=piano.SAMPLE_RATE)
    assert len(back) / piano.SAMPLE_RATE == pytest.approx(1.5, abs=0.01)
    assert float(np.max(np.abs(back))) < 1e-3


def test_the_piano_keeps_the_caps_of_pitch() -> None:
    assert upload(piano_client(Tone(), max_audio_seconds=0.5), wav_bytes(2.0), route="/piano").status_code == 413
    assert upload(piano_client(Tone()), b"", route="/piano").json()["detail"] == "the upload is empty"
    response = upload(piano_client(Tone()), b"definitely not a song", route="/piano")
    assert response.status_code == 400
    assert "ffmpeg" in response.json()["detail"]


def test_without_a_piano_the_refusal_says_why_and_pitch_still_works() -> None:
    config = settings()
    app = TestClient(create_app(config, load_estimator(config), PianoUnavailable("no soundfont at /x.sf2")))
    response = upload(app, wav_bytes(), route="/piano")
    assert response.status_code == 503
    assert response.json() == {"detail": "the piano model is not available: no soundfont at /x.sf2"}
    assert upload(app, wav_bytes()).status_code == 200


def test_piano_is_a_503_while_no_piano_is_loaded() -> None:
    response = upload(TestClient(create_app(settings())), wav_bytes(), route="/piano")
    assert response.status_code == 503
    assert response.json()["detail"] == "the piano model is not loaded"


def test_a_song_the_model_cannot_arrange_is_a_422() -> None:
    class Lost(Tone):
        def cover(self, pcm: np.ndarray) -> np.ndarray:
            raise PianoError("could not find the song's beats: no beats")

    response = upload(piano_client(Lost()), wav_bytes(), route="/piano")
    assert response.status_code == 422
    assert response.json()["detail"] == "could not find the song's beats: no beats"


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


def test_without_a_piano_the_song_is_refused_before_it_is_parsed(monkeypatch: pytest.MonkeyPatch) -> None:
    """An arm64 pod must not take in a whole song only to say it cannot play it."""
    parsed = spy_on_forms(monkeypatch)
    config = settings()
    app = TestClient(create_app(config, load_estimator(config), PianoUnavailable("no essentia")))
    assert upload(app, wav_bytes(), route="/piano").status_code == 503
    assert upload(TestClient(create_app(config)), wav_bytes(), route="/piano").status_code == 503
    assert parsed == []


def test_one_piano_at_a_time_and_the_second_is_turned_away_unread(monkeypatch: pytest.MonkeyPatch) -> None:
    """The work cannot be cancelled, so songs must not pile up behind it."""
    import threading

    started = threading.Event()
    release = threading.Event()

    class Slow(Tone):
        def cover(self, pcm: np.ndarray) -> np.ndarray:
            started.set()
            assert release.wait(10)
            return super().cover(pcm)

    app = piano_client(Slow())
    answer: dict[str, int] = {}
    first = threading.Thread(
        target=lambda: answer.update(code=upload(app, wav_bytes(), route="/piano").status_code)
    )
    first.start()
    try:
        assert started.wait(10)
        parsed = spy_on_forms(monkeypatch)
        busy = upload(app, wav_bytes(), route="/piano")
        assert busy.status_code == 503
        assert busy.json() == {"detail": "the piano is busy with another song; try again later"}
        assert parsed == []
        # Pitch is not held up by the piano.
        assert upload(app, wav_bytes()).status_code == 200
    finally:
        release.set()
        first.join(10)
    assert answer["code"] == 200
    # Free again once the first song is done.
    assert upload(app, wav_bytes(), route="/piano").status_code == 200


def test_a_piano_that_fails_mid_song_frees_the_piano() -> None:
    class Lost(Tone):
        def cover(self, pcm: np.ndarray) -> np.ndarray:
            raise PianoError("could not find the song's beats: none")

    app = piano_client(Lost())
    assert upload(app, wav_bytes(), route="/piano").status_code == 422
    assert upload(app, wav_bytes(), route="/piano").status_code == 422


def test_a_broken_snapshot_leaves_the_service_up_without_a_piano(tmp_path) -> None:
    """A snapshot transformers cannot read must not take /pitch down with it."""
    pytest.importorskip("essentia")
    (tmp_path / "config.json").write_text("{ this is not json")
    font = tmp_path / "piano.sf2"
    font.write_bytes(b"not a soundfont")
    config = settings(fake_model=False, piano_model_path=str(tmp_path), piano_soundfont_path=str(font))
    player = load_pianist(config)
    assert isinstance(player, PianoUnavailable)
    assert "the piano model did not load" in str(player)
    app = TestClient(create_app(config, load_estimator(settings()), player))
    assert app.get("/health").json()["piano"]["available"] is False
    assert upload(app, wav_bytes()).status_code == 200


def test_a_real_setup_without_its_files_starts_without_a_piano() -> None:
    config = settings(fake_model=False, piano_model_path="/nowhere/pop2piano")
    player = load_pianist(config)
    # The reason is the missing model, or on linux aarch64 the missing libraries.
    assert isinstance(player, PianoUnavailable)
