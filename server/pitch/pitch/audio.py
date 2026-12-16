"""Uploaded bytes in, mono float samples out; rendered samples in, MP3 out.

ffmpeg is the decoder on purpose: the owner uploads whatever a phone or a
YouTube download produced, and the alternative is a wall of per-format
libraries. The audio is written to a temporary file rather than fed through a
pipe, so a slow encoder can never deadlock against a full stdout buffer, and the
output is read with a hard cap so a crafted file cannot exhaust memory.
"""

from __future__ import annotations

import os
import select
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

import numpy as np

SAMPLE_RATE = 16000


DECODE_TIMEOUT_SECONDS = 60.0
"""A decode still running after this is a hang, not a slow song: the longest
upload the service accepts decodes in a few seconds."""


ENCODE_TIMEOUT_SECONDS = 120.0
"""Loudness-normalising and encoding fifteen minutes of stereo takes well under
this; past it, ffmpeg is stuck."""

MP3_BITRATE = "128k"
LOUDNESS_LUFS = -16
"""About where streaming services put a song, so the piano is neither a whisper
nor a shout next to the original."""


class AudioError(RuntimeError):
    """The bytes are not audio this machine can decode."""


class AudioTooLong(AudioError):
    """The decoded audio would be longer than the service accepts."""


def _stop(process: subprocess.Popen[bytes]) -> None:
    """End a decode we will not use, and reap it so no zombie is left behind."""
    process.kill()
    process.wait()


def _wait(process: subprocess.Popen[bytes], deadline: float) -> int:
    """ffmpeg's exit code, or a refusal when it outlives the deadline."""
    try:
        return process.wait(timeout=max(deadline - time.monotonic(), 0.0))
    except subprocess.TimeoutExpired:
        _stop(process)
        raise AudioError(f"ffmpeg did not finish in {DECODE_TIMEOUT_SECONDS:.0f} s") from None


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
        deadline = time.monotonic() + DECODE_TIMEOUT_SECONDS
        chunks: list[bytes] = []
        read = 0
        assert process.stdout is not None
        pipe = process.stdout.fileno()
        while True:
            # A crafted upload can make ffmpeg stall with its output still open,
            # and a plain read would wait for it forever. The deadline turns
            # that hang into a refused upload.
            left = deadline - time.monotonic()
            if left <= 0:
                _stop(process)
                raise AudioError(f"ffmpeg did not finish in {DECODE_TIMEOUT_SECONDS:.0f} s")
            if not select.select([pipe], [], [], left)[0]:
                continue
            chunk = os.read(pipe, 1 << 20)
            if not chunk:
                break
            read += len(chunk)
            if read > cap_bytes:
                _stop(process)
                raise AudioTooLong(
                    f"the audio is longer than the {cap_bytes / (sample_rate * 4):.0f} s this service accepts"
                )
            chunks.append(chunk)
        code = _wait(process, deadline)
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


def encode_mp3(samples: np.ndarray, *, sample_rate: int) -> bytes:
    """Stereo float samples in, an MP3 of exactly their length out.

    Loudness-normalised to about -16 LUFS, 44.1 kHz stereo at 128 kbps. The
    padding and trimming after `loudnorm` pin the length to the sample: the
    filter works at 192 kHz and moves the timestamps, and a cover that drifted
    from the song by even a few milliseconds would not line up under the video.
    """
    if samples.ndim != 2 or samples.shape[1] != 2 or samples.shape[0] == 0:
        raise AudioError(f"expected stereo samples, got an array of shape {samples.shape}")
    if shutil.which("ffmpeg") is None:
        raise AudioError("ffmpeg is not installed on this host")
    frames = samples.shape[0]
    # Pure silence has no loudness to measure: loudnorm's gain comes out
    # infinite and LAME aborts on it. There is nothing to normalise anyway.
    loudness = (
        f"loudnorm=I={LOUDNESS_LUFS}:TP=-1.5:LRA=11,aresample={sample_rate}," if samples.any() else ""
    )
    with tempfile.TemporaryDirectory(prefix="pitch-encode-") as folder:
        source = Path(folder) / "render.f32"
        target = Path(folder) / "cover.mp3"
        source.write_bytes(np.ascontiguousarray(samples, dtype="<f4").tobytes())
        try:
            # The MP3 goes to a file and `run` drains stderr while ffmpeg works,
            # so no full pipe can stall it; the timeout is for a genuine hang.
            done = subprocess.run(
                [
                    "ffmpeg", "-v", "error", "-nostdin", "-y",
                    "-f", "f32le", "-ar", str(sample_rate), "-ac", "2", "-i", str(source),
                    # Counted in samples, not seconds: loudnorm shifts the
                    # timestamps, and a trim by time came out 40 ms short on a
                    # 288 s song.
                    "-af", f"{loudness}apad=whole_len={frames},atrim=end_sample={frames}",
                    "-c:a", "libmp3lame", "-b:a", MP3_BITRATE, "-ar", str(sample_rate), "-ac", "2",
                    str(target),
                ],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=ENCODE_TIMEOUT_SECONDS,
            )
        except subprocess.TimeoutExpired:
            raise AudioError(f"ffmpeg did not finish encoding in {ENCODE_TIMEOUT_SECONDS:.0f} s") from None
        if done.returncode != 0:
            raise AudioError(f"ffmpeg could not encode the MP3: {_tail(done.stderr.decode('utf-8', 'replace'))}")
        return target.read_bytes()
