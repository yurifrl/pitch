"""The whole pipeline against the real checkpoint: a tone in, its pitch out.

Skipped unless the weights are on the machine, because they are 180 MB and are
never committed. The image bakes them in, so this runs there; locally, point
`PITCH_WEIGHTS_PATH` at a copy (see the README) to run it too.
"""

from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest
import torch

from pitch.rmvpe import SAMPLE_RATE, Estimator

DEFAULT_CACHE = Path.home() / ".cache" / "pitch" / "rmvpe.pt"


def checkpoint() -> Path | None:
    candidate = Path(os.environ.get("PITCH_WEIGHTS_PATH") or DEFAULT_CACHE)
    return candidate if candidate.is_file() else None


pytestmark = pytest.mark.skipif(
    checkpoint() is None, reason="rmvpe.pt is not on this machine"
)


def tone(hz: float, seconds: float = 2.0) -> np.ndarray:
    """A pure sine at `hz`, at the rate the model was trained on."""
    times = np.arange(int(seconds * SAMPLE_RATE), dtype=np.float32) / SAMPLE_RATE
    return (0.3 * np.sin(2.0 * np.pi * hz * times)).astype(np.float32)


@pytest.fixture(scope="module")
def estimator() -> Estimator:
    path = checkpoint()
    assert path is not None
    return Estimator.load(str(path), torch.device("cpu"))


@pytest.mark.parametrize("hz", [220.0, 440.0, 660.0])
def test_a_tone_comes_back_at_its_own_pitch(estimator: Estimator, hz: float) -> None:
    frames = estimator.frames(tone(hz), 0.03)
    voiced = frames[frames[:, 0] > 0.0]
    assert len(voiced) > len(frames) * 0.9, "the tone should be voiced throughout"
    measured = float(np.median(voiced[:, 0]))
    assert measured == pytest.approx(hz, rel=0.02)


def test_silence_is_unvoiced_and_never_invents_pitch(estimator: Estimator) -> None:
    frames = estimator.frames(np.zeros(SAMPLE_RATE, dtype=np.float32), 0.03)
    assert np.all(frames[:, 0] == 0.0)


def test_frames_come_out_ten_milliseconds_apart(estimator: Estimator) -> None:
    frames = estimator.frames(tone(440.0, seconds=1.0), 0.03)
    # 1 s of audio, one frame per 10 ms, with the ends padded by the STFT.
    assert abs(len(frames) - 100) <= 1
    assert frames.shape[1] == 2


def test_a_song_longer_than_one_window_reads_the_same_note_throughout(
    estimator: Estimator, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Small windows, so a few seconds cross several seams: every frame still says 440 Hz."""
    import pitch.rmvpe as rmvpe

    monkeypatch.setattr(rmvpe, "WINDOW_FRAMES", 128)
    monkeypatch.setattr(rmvpe, "CONTEXT_FRAMES", 64)
    seconds = 5.0
    frames = estimator.frames(tone(440.0, seconds), threshold=0.03)

    assert frames.shape == (int(seconds * 100) + 1, 2)
    inner = frames[10:-10, 0]
    assert np.all(inner > 0.0)
    assert np.max(np.abs(1200.0 * np.log2(inner / 440.0))) < 20.0
