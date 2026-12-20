"""Rendered piano samples in, an MP3 exactly as long as the song out."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from songcore.audio import AudioError, tail

ENCODE_TIMEOUT_SECONDS = 120.0
"""Loudness-normalising and encoding fifteen minutes of stereo takes well under
this; past it, ffmpeg is stuck."""

MP3_BITRATE = "128k"
LOUDNESS_LUFS = -16
"""About where streaming services put a song, so the piano is neither a whisper
nor a shout next to the original."""


def encode_mp3(samples: np.ndarray, *, sample_rate: int) -> bytes:
    """Stereo float samples in, an MP3 of exactly their length out.

    Loudness-normalised to about -16 LUFS, stereo at 128 kbps. The padding and
    trimming after `loudnorm` pin the length to the sample: the filter works at
    192 kHz and moves the timestamps, and a cover that drifted from the song by
    even a few milliseconds would not line up under the video.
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
    with tempfile.TemporaryDirectory(prefix="piano-encode-") as folder:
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
            raise AudioError(f"ffmpeg could not encode the MP3: {tail(done.stderr.decode('utf-8', 'replace'))}")
        return target.read_bytes()
