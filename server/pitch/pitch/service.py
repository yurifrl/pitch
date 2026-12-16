"""The HTTP face: one health check, a pitch measurement and a piano cover.

Two rules decide the shape. The secret is checked before the upload is read, so
a stranger cannot make the service decode megabytes; and every cap is enforced
while reading, so a crafted file cannot exhaust the node's memory. The models
are loaded once, at startup, because a request that loaded hundreds of MB of
weights would time out long before it answered.

The piano is optional: when its model cannot load (not configured, or a
platform without its libraries) the service still serves /pitch, /health says
why the piano is missing, and /piano refuses with that reason.
"""

from __future__ import annotations

import hmac
import threading
import time
from typing import Any, Protocol

import numpy as np
from fastapi.concurrency import run_in_threadpool
from fastapi import Depends, FastAPI, File, Request, UploadFile
from fastapi.responses import JSONResponse, Response

from . import piano
from .audio import SAMPLE_RATE, AudioError, AudioTooLong, decode_to_pcm, encode_mp3
from .config import Settings
from .piano import Pianist, PianoError, PianoUnavailable
from .rmvpe import HOP_MS, Estimator

MODEL_NAME = "rmvpe"
"""What the response calls the model it ran."""


class _Refused(Exception):
    """A request the service will not serve; carries its own status code."""

    def __init__(self, detail: str, status_code: int) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


class EstimatorLike(Protocol):
    """What the routes need from a loaded model; the fake one satisfies it too."""

    device: Any

    def frames(self, pcm: np.ndarray, threshold: float) -> np.ndarray: ...


class FakeEstimator:
    """A model that answers silence, for wiring checks without the weights.

    It refuses to invent pitch: every frame is unvoiced, so a client sees the
    contract (frame count, hop, device, timing) and nothing that looks like a
    real measurement.
    """

    device = "cpu"

    def frames(self, pcm: np.ndarray, threshold: float) -> np.ndarray:
        return np.zeros((len(pcm) // 160, 2), dtype=np.float32)


class PianistLike(Protocol):
    """What /piano needs from a loaded piano model; the fake one satisfies it too."""

    device: Any
    composer: str

    def cover(self, pcm: np.ndarray) -> np.ndarray: ...


class FakePianist:
    """A piano that plays nothing, for wiring checks without the weights.

    Silence of the right length: the client sees the contract (an MP3 exactly
    as long as the song) and nothing that sounds like a real arrangement.
    """

    device = "cpu"
    composer = "fake"

    def cover(self, pcm: np.ndarray) -> np.ndarray:
        return np.zeros((len(pcm), 2), dtype=np.float32)


def load_estimator(settings: Settings) -> EstimatorLike:
    """The model the app serves, or the fake one when asked."""
    if settings.fake_model:
        return FakeEstimator()
    import torch

    return Estimator.load(settings.model_path, torch.device(settings.device))


def load_pianist(settings: Settings) -> PianistLike | PianoUnavailable:
    """The piano the app serves, the fake one when asked, or why there is none.

    Never raises for a missing piano: the service must still start and measure
    pitch without it, so the reason is handed to the app to report instead.
    """
    if settings.fake_model:
        return FakePianist()
    try:
        return Pianist.load(
            settings.piano_model_path,
            settings.piano_soundfont_path,
            settings.piano_composer,
            settings.device,
        )
    except PianoUnavailable as error:
        return error


def create_app(
    settings: Settings,
    estimator: EstimatorLike | None = None,
    pianist: PianistLike | PianoUnavailable | None = None,
) -> FastAPI:
    """The app, with `estimator` and `pianist` served when they are given."""
    app = FastAPI(title="pitch", version="1")
    app.state.estimator = estimator
    app.state.pianist = pianist
    # One cover at a time. The work runs on a thread that cannot be cancelled,
    # so a client that gives up does not stop it; queueing more behind it would
    # stack gigabytes of songs past the pod's memory limit. A second request is
    # turned away at once instead, and the client tries again later.
    piano_busy = threading.Lock()

    @app.exception_handler(_Refused)
    async def refused(_request: Request, error: _Refused) -> JSONResponse:
        return JSONResponse({"detail": error.detail}, status_code=error.status_code)

    @app.middleware("http")
    async def secret(request: Request, call_next: Any) -> Any:
        # Middleware, not a route dependency: FastAPI parses a multipart form,
        # spooling the upload to disk, before it solves a route's dependencies.
        # Here the secret and the announced size are refused before any of the
        # body is read. /health and the docs stay open.
        if request.method != "POST":
            return await call_next(request)
        given = request.headers.get("x-pitch-secret")
        if given is None or not hmac.compare_digest(given.encode(), settings.secret.encode()):
            return JSONResponse({"detail": "missing or wrong X-Pitch-Secret"}, status_code=401)
        announced = request.headers.get("content-length")
        if announced is not None and announced.isdigit() and int(announced) > settings.max_upload_bytes:
            return JSONResponse({"detail": _too_big(settings.max_upload_bytes)}, status_code=413)
        if request.url.path != "/piano":
            return await call_next(request)
        # The piano's refusals come here too, for the same reason: a pod that
        # cannot play, or is already playing, should not take in a whole song.
        missing = piano_missing()
        if missing is not None:
            return JSONResponse({"detail": missing}, status_code=503)
        if not piano_busy.acquire(blocking=False):
            return JSONResponse({"detail": "the piano is busy with another song; try again later"}, status_code=503)
        try:
            # Released only when the route is done: its thread work runs under
            # anyio's shield, so even a cancelled request waits for the thread
            # to finish before this line is reached.
            return await call_next(request)
        finally:
            piano_busy.release()

    def loaded() -> EstimatorLike:
        model = app.state.estimator
        if model is None:
            raise _Refused("the model is not loaded", 503)
        return model

    def piano_missing() -> str | None:
        """Why /piano cannot play, or None when it can."""
        player = app.state.pianist
        if player is None:
            return "the piano model is not loaded"
        if isinstance(player, PianoUnavailable):
            return f"the piano model is not available: {player}"
        return None

    def piano_health() -> dict[str, Any]:
        player = app.state.pianist
        if player is None or isinstance(player, PianoUnavailable):
            reason = "not loaded" if player is None else str(player)
            return {"available": False, "model": piano.MODEL_NAME, "detail": reason}
        return {
            "available": True,
            "model": piano.MODEL_NAME,
            "composer": player.composer,
            "device": str(player.device),
        }

    @app.get("/health")
    async def health() -> JSONResponse:
        # Readiness follows the pitch model only: a pod without the piano still
        # does its first job, and taking it out of service would lose that too.
        model = app.state.estimator
        if model is None:
            body = {
                "status": "loading",
                "model_loaded": False,
                "model": MODEL_NAME,
                "device": None,
                "piano": piano_health(),
            }
            return JSONResponse(body, status_code=503)
        body = {
            "status": "ok",
            "model_loaded": True,
            "model": MODEL_NAME,
            "device": str(model.device),
            "piano": piano_health(),
        }
        return JSONResponse(body)

    @app.post("/pitch")
    async def pitch(
        file: UploadFile = File(...),
        model: EstimatorLike = Depends(loaded),
    ) -> JSONResponse:
        started = time.perf_counter()
        pcm = await _upload_pcm(file, settings, SAMPLE_RATE)
        # On a worker thread: the model takes a while on a CPU, and the loop
        # must keep answering /health meanwhile, or the cluster calls the pod
        # unready and cuts this very request.
        frames = await run_in_threadpool(model.frames, pcm, settings.confidence_threshold)
        return JSONResponse(
            {
                "hop_ms": HOP_MS,
                "frames": [[round(float(hz), 3), round(float(conf), 4)] for hz, conf in frames],
                "duration": round(len(pcm) / SAMPLE_RATE, 3),
                "model": MODEL_NAME,
                "device": str(model.device),
                "seconds_taken": round(time.perf_counter() - started, 3),
            }
        )

    @app.post("/piano")
    async def piano_cover(file: UploadFile = File(...)) -> Response:
        # The middleware has already turned this away unless a piano is loaded.
        player: PianistLike = app.state.pianist
        started = time.perf_counter()
        pcm = await _upload_pcm(file, settings, piano.SAMPLE_RATE)
        # Both on worker threads, for the same reason as /pitch: the model and
        # the encoder take seconds, and /health must keep answering meanwhile.
        try:
            samples = await run_in_threadpool(player.cover, pcm)
        except PianoError as error:
            raise _Refused(str(error), 422) from error
        try:
            mp3 = await run_in_threadpool(lambda: encode_mp3(samples, sample_rate=piano.SAMPLE_RATE))
        except AudioError as error:
            raise _Refused(str(error), 500) from error
        return Response(
            mp3,
            media_type="audio/mpeg",
            headers={
                "X-Duration": f"{len(pcm) / piano.SAMPLE_RATE:.3f}",
                "X-Model": f"{piano.MODEL_NAME}/{player.composer}",
                "X-Seconds-Taken": f"{time.perf_counter() - started:.3f}",
            },
        )

    return app


async def _upload_pcm(file: UploadFile, settings: Settings, sample_rate: int) -> np.ndarray:
    """The upload, under the caps, decoded to mono samples at `sample_rate`."""
    data = await _read_capped(file, settings.max_upload_bytes)
    try:
        return await _decode(data, settings.max_audio_seconds, sample_rate)
    except AudioTooLong as error:
        raise _Refused(str(error), 413) from error
    except AudioError as error:
        raise _Refused(str(error), 400) from error


async def _read_capped(file: UploadFile, limit: int) -> bytes:
    """Read the upload, refusing past `limit` bytes rather than trusting a header."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise _Refused(_too_big(limit), 413)
        chunks.append(chunk)
    if total == 0:
        raise _Refused("the upload is empty", 413)
    return b"".join(chunks)


async def _decode(data: bytes, max_seconds: float, sample_rate: int) -> np.ndarray:
    """ffmpeg runs in a subprocess; keep the event loop free while it does."""
    import anyio

    return await anyio.to_thread.run_sync(
        lambda: decode_to_pcm(data, max_seconds=max_seconds, sample_rate=sample_rate)
    )


def _too_big(limit: int) -> str:
    return f"the upload is larger than {limit / (1024 * 1024):.0f} MB"
