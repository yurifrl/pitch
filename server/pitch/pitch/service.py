"""The HTTP face: one health check, one pitch measurement.

Two rules decide the shape. The secret is checked before the upload is read, so
a stranger cannot make the service decode megabytes; and every cap is enforced
while reading, so a crafted file cannot exhaust the node's memory. The model is
loaded once, at startup, because a request that loaded 180 MB of weights would
time out long before it answered.
"""

from __future__ import annotations

import hmac
import time
from typing import Any, Protocol

import numpy as np
from fastapi.concurrency import run_in_threadpool
from fastapi import Depends, FastAPI, File, Header, Request, UploadFile
from fastapi.responses import JSONResponse

from .audio import SAMPLE_RATE, AudioError, AudioTooLong, decode_to_pcm
from .config import Settings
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


def load_estimator(settings: Settings) -> EstimatorLike:
    """The model the app serves, or the fake one when asked."""
    if settings.fake_model:
        return FakeEstimator()
    import torch

    return Estimator.load(settings.model_path, torch.device(settings.device))


def create_app(settings: Settings, estimator: EstimatorLike | None = None) -> FastAPI:
    """The app, with `estimator` served when one is given."""
    app = FastAPI(title="pitch", version="1")
    app.state.estimator = estimator

    @app.exception_handler(_Refused)
    async def refused(_request: Request, error: _Refused) -> JSONResponse:
        return JSONResponse({"detail": error.detail}, status_code=error.status_code)

    def secret(
        request: Request,
        x_pitch_secret: str | None = Header(default=None, alias="X-Pitch-Secret"),
    ) -> None:
        # The secret and the size are both refused before the body is parsed:
        # a stranger cannot make the service spool an upload to disk.
        if x_pitch_secret is None or not hmac.compare_digest(x_pitch_secret, settings.secret):
            raise _Refused("missing or wrong X-Pitch-Secret", 401)
        announced = request.headers.get("content-length")
        if announced is not None and announced.isdigit() and int(announced) > settings.max_upload_bytes:
            raise _Refused(_too_big(settings.max_upload_bytes), 413)

    def loaded() -> EstimatorLike:
        model = app.state.estimator
        if model is None:
            raise _Refused("the model is not loaded", 503)
        return model

    @app.get("/health")
    async def health() -> JSONResponse:
        model = app.state.estimator
        if model is None:
            body = {"status": "loading", "model_loaded": False, "model": MODEL_NAME, "device": None}
            return JSONResponse(body, status_code=503)
        body = {
            "status": "ok",
            "model_loaded": True,
            "model": MODEL_NAME,
            "device": str(model.device),
        }
        return JSONResponse(body)

    @app.post("/pitch", dependencies=[Depends(secret)])
    async def pitch(
        file: UploadFile = File(...),
        model: EstimatorLike = Depends(loaded),
    ) -> JSONResponse:
        started = time.perf_counter()
        data = await _read_capped(file, settings.max_upload_bytes)
        try:
            pcm = await _decode(data, settings.max_audio_seconds)
        except AudioTooLong as error:
            raise _Refused(str(error), 413) from error
        except AudioError as error:
            raise _Refused(str(error), 400) from error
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

    return app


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


async def _decode(data: bytes, max_seconds: float) -> np.ndarray:
    """ffmpeg runs in a subprocess; keep the event loop free while it does."""
    import anyio

    return await anyio.to_thread.run_sync(
        lambda: decode_to_pcm(data, max_seconds=max_seconds)
    )


def _too_big(limit: int) -> str:
    return f"the upload is larger than {limit / (1024 * 1024):.0f} MB"
