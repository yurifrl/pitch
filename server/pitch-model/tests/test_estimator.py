"""The whole pipeline against the real checkpoint: a tone in, its pitch out.

Skipped unless the weights are on the machine, because they are 180 MB and are
never committed. The image bakes them in, so this runs there; locally, point
`PITCH_MODEL_PATH` at a copy (see the README) to run it too.
"""

from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest
import torch

from pitch_model.rmvpe import SAMPLE_RATE, Estimator

DEFAULT_CACHE = Path.home() / ".cache" / "pitch-model" / "rmvpe.pt"


def checkpoint() -> Path | None:
    candidate = Path(os.environ.get("PITCH_MODEL_PATH") or DEFAULT_CACHE)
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
