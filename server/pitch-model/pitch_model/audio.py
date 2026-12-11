"""Uploaded bytes in, 16 kHz mono float samples out.

ffmpeg is the decoder on purpose: the owner uploads whatever a phone or a
YouTube download produced, and the alternative is a wall of per-format
libraries. The audio is written to a temporary file rather than fed through a
pipe, so a slow encoder can never deadlock against a full stdout buffer, and the
output is read with a hard cap so a crafted file cannot exhaust memory.
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np

SAMPLE_RATE = 16000


class AudioError(RuntimeError):
    """The bytes are not audio this machine can decode."""


class AudioTooLong(AudioError):
    """The decoded audio would be longer than the service accepts."""


def decode_to_pcm(data: bytes, *, max_seconds: float, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Mono float32 samples at `sample_rate`, at most `max_seconds` of them."""
    if not data:
        raise AudioError("the upload is empty")
    cap_bytes = int(max_seconds * sample_rate * 4) + 4
    with tempfile.TemporaryDirectory(prefix="pitch-upload-") as folder:
        source = Path(folder) / "upload"
        source.write_bytes(data)
        return _ffmpeg_pcm(source, cap_bytes, sample_rate)


def _ffmpeg_pcm(source: Path, cap_bytes: int, sample_rate: int) -> np.ndarray:
    if shutil.which("ffmpeg") is None:
        raise AudioError("ffmpeg is not installed on this host")
    # stderr goes to a file, not a pipe: a corrupt upload can make ffmpeg say a
    # great deal, and a full stderr pipe would stop it while stdout is drained.
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen(
            [
                "ffmpeg", "-v", "error", "-nostdin", "-y",
                "-i", str(source),
                "-vn", "-ac", "1", "-ar", str(sample_rate),
                "-f", "f32le", "-",
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=errors,
        )
        chunks: list[bytes] = []
        read = 0
        assert process.stdout is not None
        while True:
            chunk = process.stdout.read(1 << 20)
            if not chunk:
                break
            read += len(chunk)
            if read > cap_bytes:
                process.kill()
                process.wait()
                raise AudioTooLong(
                    f"the audio is longer than the {cap_bytes / (sample_rate * 4):.0f} s this service accepts"
                )
            chunks.append(chunk)
        code = process.wait()
        errors.seek(0)
        stderr = errors.read().decode("utf-8", "replace")
    if code != 0:
        raise AudioError(f"ffmpeg could not decode the upload: {_tail(stderr)}")
    pcm = np.frombuffer(b"".join(chunks), dtype="<f4")
    if pcm.size == 0:
        raise AudioError(f"the upload has no audio: {_tail(stderr) or 'ffmpeg returned nothing'}")
    return np.ascontiguousarray(pcm, dtype=np.float32)


def _tail(text: str, limit: int = 400) -> str:
    stripped = text.strip()
    return stripped[-limit:] if len(stripped) > limit else stripped
