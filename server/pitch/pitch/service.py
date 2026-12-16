"""The HTTP face: one health check, one pitch measurement.

The guard, the caps and the refusal shape come from `songcore.http`: the secret
is checked before the upload is read, and every cap is enforced while reading.
The model is loaded once, at startup, because a request that loaded 180 MB of
weights would time out long before it answered.
"""

from __future__ import annotations

import time
from typing import Any, Protocol

import numpy as np
from fastapi import Depends, FastAPI, File, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from songcore.http import Refused, guard_uploads, upload_pcm

from .config import Settings
from .rmvpe import HOP_MS, SAMPLE_RATE, Estimator

MODEL_NAME = "rmvpe"
"""What the response calls the model it ran."""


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
    guard_uploads(
        app, header="X-Pitch-Secret", secret=settings.secret, max_upload_bytes=settings.max_upload_bytes
    )

    def loaded() -> EstimatorLike:
        model = app.state.estimator
        if model is None:
            raise Refused("the model is not loaded", 503)
        return model

    @app.get("/health")
    async def health() -> JSONResponse:
        model = app.state.estimator
        if model is None:
            body = {"status": "loading", "model_loaded": False, "model": MODEL_NAME, "device": None}
            return JSONResponse(body, status_code=503)
        body = {"status": "ok", "model_loaded": True, "model": MODEL_NAME, "device": str(model.device)}
        return JSONResponse(body)

    @app.post("/pitch")
    async def pitch(
        file: UploadFile = File(...),
        model: EstimatorLike = Depends(loaded),
    ) -> JSONResponse:
        started = time.perf_counter()
        pcm = await upload_pcm(
            file,
            max_upload_bytes=settings.max_upload_bytes,
            max_audio_seconds=settings.max_audio_seconds,
            sample_rate=SAMPLE_RATE,
        )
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
