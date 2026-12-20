"""The HTTP face: one health check and one piano cover.

The guard, the caps and the refusal shape come from `songcore.http`: the secret
is checked before the upload is read, and every cap is enforced while reading.
The model is loaded once, at startup.

Playing the piano is this service's whole job, so a pod without its model is
not ready: /health answers 503 with the reason, and so does /piano. The process
itself stays up, so the logs and /health can say what is wrong instead of a
crash loop saying nothing.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Protocol

import numpy as np
from fastapi import FastAPI, File, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response
from songcore.audio import AudioError
from songcore.http import CallNext, Refused, guard_uploads, refusal, upload_pcm

from .config import Settings
from .encode import encode_mp3
from .pianist import MODEL_NAME, SAMPLE_RATE, Pianist, PianoError, PianoUnavailable

logger = logging.getLogger("piano")


class PianistLike(Protocol):
    """What /piano needs from a loaded model; the fake one satisfies it too."""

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


def load_pianist(settings: Settings) -> PianistLike | PianoUnavailable:
    """The piano the app serves, the fake one when asked, or why there is none.

    Never raises for a missing piano: the reason is handed to the app, which
    reports it in /health and in /piano's refusal.
    """
    if settings.fake_model:
        return FakePianist()
    try:
        return Pianist.load(settings.model_path, settings.soundfont_path, settings.composer, settings.device)
    except PianoUnavailable as error:
        return error


def create_app(settings: Settings, pianist: PianistLike | PianoUnavailable | None = None) -> FastAPI:
    """The app, playing `pianist` when one is given."""
    app = FastAPI(title="piano", version="1")
    app.state.pianist = pianist
    # One cover at a time. The work runs on a thread that cannot be cancelled,
    # so a client that gives up does not stop it; queueing more behind it would
    # stack gigabytes of songs past the pod's memory limit. A second request is
    # turned away at once instead, and the client tries again later.
    busy = threading.Lock()

    def missing() -> str | None:
        """Why the piano cannot play, or None when it can."""
        player = app.state.pianist
        if player is None:
            return "the piano model is not loaded"
        if isinstance(player, PianoUnavailable):
            return f"the piano model is not available: {player}"
        return None

    # Added before the guard, so it runs after it (see `guard_uploads`): only a
    # caller with the secret learns the piano is missing or busy. Both are
    # refused before the song is read: a pod that cannot play, or is already
    # playing, should not take in a whole song.
    @app.middleware("http")
    async def one_at_a_time(request: Request, call_next: CallNext) -> Response:
        if request.method != "POST" or request.url.path != "/piano":
            return await call_next(request)
        reason = missing()
        if reason is not None:
            return refusal(reason, 503)
        if not busy.acquire(blocking=False):
            return refusal("the piano is busy with another song; try again later", 503)
        try:
            # Released only when the route is done: its thread work runs under
            # anyio's shield, so even a cancelled request waits for the thread
            # to finish before this line is reached.
            return await call_next(request)
        finally:
            busy.release()

    guard_uploads(
        app, header="X-Piano-Secret", secret=settings.secret, max_upload_bytes=settings.max_upload_bytes
    )

    @app.get("/health")
    async def health() -> JSONResponse:
        reason = missing()
        if reason is not None:
            return JSONResponse({"status": "unavailable", "detail": reason}, status_code=503)
        player: PianistLike = app.state.pianist
        return JSONResponse(
            {"status": "ok", "model": MODEL_NAME, "composer": player.composer, "device": str(player.device)}
        )

    @app.post("/piano")
    async def piano(file: UploadFile = File(...)) -> Response:
        # The middleware has already turned this away unless a piano is loaded.
        player: PianistLike = app.state.pianist
        started = time.perf_counter()
        pcm = await upload_pcm(
            file,
            max_upload_bytes=settings.max_upload_bytes,
            max_audio_seconds=settings.max_audio_seconds,
            sample_rate=SAMPLE_RATE,
        )
        # Both on worker threads: the model and the encoder take seconds, and
        # /health must keep answering meanwhile.
        try:
            samples = await run_in_threadpool(player.cover, pcm)
        except PianoError as error:
            raise Refused(str(error), 422) from error
        except Exception as error:
            # Anything else from the model or the synth is the service's fault,
            # not the song's: still a `{"detail": ...}`, as the contract says,
            # and logged in full so the reason is not lost.
            logger.exception("the cover failed")
            raise Refused(f"the cover failed: {type(error).__name__}: {error}", 500) from error
        try:
            mp3 = await run_in_threadpool(lambda: encode_mp3(samples, sample_rate=SAMPLE_RATE))
        except AudioError as error:
            raise Refused(str(error), 500) from error
        return Response(
            mp3,
            media_type="audio/mpeg",
            headers={
                "X-Duration": f"{len(pcm) / SAMPLE_RATE:.3f}",
                "X-Model": f"{MODEL_NAME}/{player.composer}",
                "X-Seconds-Taken": f"{time.perf_counter() - started:.3f}",
            },
        )

    return app
