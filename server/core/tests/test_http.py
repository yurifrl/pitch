"""The upload guard, the caps while reading, and the refusal shape."""

from __future__ import annotations

import io
import wave

import numpy as np
import pytest
from fastapi import FastAPI, File, Request, UploadFile
from fastapi.testclient import TestClient

from songcore.http import Refused, guard_uploads, refusal, upload_pcm

SECRET = "s3cret"
HEADER = "X-Test-Secret"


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


def make_app(*, max_upload_bytes: int = 4 * 1024 * 1024, max_audio_seconds: float = 60.0, inner: bool = False) -> FastAPI:
    """A service in miniature: one upload route that answers how many samples it heard."""
    app = FastAPI()
    if inner:
        # What a service adds of its own, before the guard, as the docstring asks.
        @app.middleware("http")
        async def closed(request: Request, call_next):  # type: ignore[no-untyped-def]
            if request.method == "POST":
                return refusal("closed for the day", 503)
            return await call_next(request)

    guard_uploads(app, header=HEADER, secret=SECRET, max_upload_bytes=max_upload_bytes)

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.post("/upload")
    async def route(file: UploadFile = File(...)) -> dict[str, int]:
        pcm = await upload_pcm(
            file, max_upload_bytes=max_upload_bytes, max_audio_seconds=max_audio_seconds, sample_rate=16000
        )
        return {"samples": int(pcm.size)}

    @app.post("/teapot")
    async def teapot() -> None:
        raise Refused("short and stout", 418)

    return app


def upload(app: FastAPI, body: bytes, secret: str | None = SECRET):
    headers = {} if secret is None else {HEADER: secret}
    return TestClient(app).post("/upload", files={"file": ("song.wav", body, "audio/wav")}, headers=headers)


def spy_on_forms(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """The paths whose multipart body was parsed (and so spooled) by the app."""
    parsed: list[str] = []
    original = Request.form

    def spy(self: Request, *args: object, **kwargs: object):
        parsed.append(self.url.path)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(Request, "form", spy)
    return parsed


def test_a_good_upload_is_decoded_at_the_asked_rate() -> None:
    response = upload(make_app(), wav_bytes(1.0))
    assert response.status_code == 200
    assert response.json()["samples"] == pytest.approx(16000, abs=2)


@pytest.mark.parametrize("secret", [None, "", "wrong", SECRET + "x"])
def test_a_request_without_the_right_secret_is_refused_by_the_header_s_name(secret: str | None) -> None:
    response = upload(make_app(), wav_bytes(), secret=secret)
    assert response.status_code == 401
    assert response.json() == {"detail": f"missing or wrong {HEADER}"}


def test_get_stays_open_without_the_secret() -> None:
    assert TestClient(make_app()).get("/health").status_code == 200


def test_a_stranger_s_upload_is_refused_before_any_of_it_is_parsed(monkeypatch: pytest.MonkeyPatch) -> None:
    """The multipart parser spools to disk, so it must not run for a wrong secret or size."""
    parsed = spy_on_forms(monkeypatch)
    refused = upload(make_app(), wav_bytes(), secret="wrong")
    too_big = upload(make_app(max_upload_bytes=1024), wav_bytes())
    assert (refused.status_code, too_big.status_code) == (401, 413)
    assert parsed == []
    # The spy does see a request that is let in, so the empty list means something.
    upload(make_app(), wav_bytes())
    assert parsed == ["/upload"]


def test_an_announced_size_past_the_cap_is_a_413() -> None:
    response = upload(make_app(max_upload_bytes=1024), wav_bytes(1.0))
    assert response.status_code == 413
    assert response.json() == {"detail": "the upload is larger than 0 MB"}


def test_a_body_past_the_cap_is_refused_while_reading_whatever_the_header_says() -> None:
    import asyncio

    from songcore.http import read_capped

    class Body:
        def __init__(self, size: int) -> None:
            self.left = size

        async def read(self, n: int) -> bytes:
            take = min(n, self.left)
            self.left -= take
            return b"x" * take

    with pytest.raises(Refused) as raised:
        asyncio.run(read_capped(Body(3 * 1024 * 1024), 2 * 1024 * 1024))  # type: ignore[arg-type]
    assert raised.value.status_code == 413
    assert asyncio.run(read_capped(Body(10), 1024)) == b"x" * 10  # type: ignore[arg-type]


def test_an_empty_upload_is_refused() -> None:
    response = upload(make_app(), b"")
    assert response.status_code == 413
    assert response.json() == {"detail": "the upload is empty"}


def test_audio_past_the_length_cap_is_a_413_not_a_400() -> None:
    response = upload(make_app(max_audio_seconds=0.5), wav_bytes(2.0))
    assert response.status_code == 413
    assert "longer than" in response.json()["detail"]


def test_a_file_that_is_not_audio_is_a_400_with_what_ffmpeg_said() -> None:
    response = upload(make_app(), b"definitely not a song")
    assert response.status_code == 400
    assert "ffmpeg" in response.json()["detail"]


def test_a_refusal_raised_in_a_route_keeps_its_status_and_shape() -> None:
    response = TestClient(make_app()).post("/teapot", headers={HEADER: SECRET})
    assert response.status_code == 418
    assert response.json() == {"detail": "short and stout"}


def test_the_secret_is_checked_before_the_service_s_own_middleware() -> None:
    """A stranger learns nothing from the service's own refusals (busy, unavailable)."""
    app = make_app(inner=True)
    assert upload(app, wav_bytes(), secret="wrong").status_code == 401
    assert upload(app, wav_bytes()).json() == {"detail": "closed for the day"}
