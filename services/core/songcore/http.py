"""The HTTP face both services share: the guard, the caps and the refusal shape.

Two rules decide it. The secret is checked before the upload is read, so a
stranger cannot make a service spool or decode megabytes; and every cap is
enforced while reading, so a crafted file cannot exhaust the node's memory.
Every refusal is `{"detail": "..."}` with its status code.
"""

from __future__ import annotations

import hmac
from collections.abc import Awaitable, Callable

import anyio
import numpy as np
from fastapi import FastAPI, Request, UploadFile
from fastapi.responses import JSONResponse, Response

from .audio import AudioError, AudioTooLong, decode_to_pcm

CallNext = Callable[[Request], Awaitable[Response]]


class Refused(Exception):
    """A request the service will not serve; carries its own status code."""

    def __init__(self, detail: str, status_code: int) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def refusal(detail: str, status_code: int) -> JSONResponse:
    """The one shape a refusal takes, also where raising `Refused` cannot reach."""
    return JSONResponse({"detail": detail}, status_code=status_code)


def guard_uploads(app: FastAPI, *, header: str, secret: str, max_upload_bytes: int) -> None:
    """Answer `Refused` as a refusal, and turn away a bad POST before its body is read.

    Middleware, not a route dependency: FastAPI parses a multipart form,
    spooling the upload to disk, before it solves a route's dependencies. Here
    the secret (compared in constant time) and the announced size are refused
    before any of the body is read. GET (/health, the docs) stays open.

    Call it after adding the service's own middleware: Starlette runs the last
    one added first, so the secret is checked before anything the service adds
    (the piano's busy check must not tell a stranger it is busy).
    """

    @app.exception_handler(Refused)
    async def refused(_request: Request, error: Refused) -> JSONResponse:
        return refusal(error.detail, error.status_code)

    expected = secret.encode()

    @app.middleware("http")
    async def guard(request: Request, call_next: CallNext) -> Response:
        if request.method != "POST":
            return await call_next(request)
        given = request.headers.get(header)
        if given is None or not hmac.compare_digest(given.encode(), expected):
            return refusal(f"missing or wrong {header}", 401)
        announced = request.headers.get("content-length")
        if announced is not None and announced.isdigit() and int(announced) > max_upload_bytes:
            return refusal(too_big(max_upload_bytes), 413)
        return await call_next(request)


async def upload_pcm(
    file: UploadFile, *, max_upload_bytes: int, max_audio_seconds: float, sample_rate: int
) -> np.ndarray:
    """The upload, under the caps, decoded to mono float32 samples at `sample_rate`.

    Too big or too long is a 413, anything ffmpeg cannot decode a 400. The
    decode runs on a worker thread so the loop keeps answering /health.
    """
    data = await read_capped(file, max_upload_bytes)
    try:
        return await anyio.to_thread.run_sync(
            lambda: decode_to_pcm(data, max_seconds=max_audio_seconds, sample_rate=sample_rate)
        )
    except AudioTooLong as error:
        raise Refused(str(error), 413) from error
    except AudioError as error:
        raise Refused(str(error), 400) from error


async def read_capped(file: UploadFile, limit: int) -> bytes:
    """Read the upload, refusing past `limit` bytes rather than trusting a header."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise Refused(too_big(limit), 413)
        chunks.append(chunk)
    if total == 0:
        raise Refused("the upload is empty", 413)
    return b"".join(chunks)


def too_big(limit: int) -> str:
    return f"the upload is larger than {limit / (1024 * 1024):.0f} MB"
