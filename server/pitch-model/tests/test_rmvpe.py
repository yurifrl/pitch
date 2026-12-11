"""The model's arithmetic, without the 180 MB of weights."""

from __future__ import annotations

import numpy as np
import pytest
import torch

from pitch_model.rmvpe import (
    CENTS_OFFSET,
    E2E,
    N_CLASS,
    N_FFT,
    N_MELS,
    MelSpectrogram,
    cents_mapping,
    mel_basis,
    salience_to_frames,
)


def test_cents_mapping_is_twenty_cents_a_bin_from_the_offset() -> None:
    cents = cents_mapping()
    assert cents.shape == (N_CLASS,)
    assert cents[0] == CENTS_OFFSET
    assert np.allclose(np.diff(cents), 20.0)


def test_salience_at_one_bin_decodes_to_that_bin_s_pitch() -> None:
    cents = cents_mapping()
    salience = np.zeros((1, N_CLASS), dtype=np.float32)
    salience[0, 100] = 0.9
    frames = salience_to_frames(salience, threshold=0.03)
    assert frames[0, 0] == pytest.approx(10.0 * 2.0 ** (cents[100] / 1200.0), abs=1e-3)
    assert frames[0, 1] == pytest.approx(0.9)


def test_a_quiet_frame_is_unvoiced_but_still_reports_its_confidence() -> None:
    salience = np.zeros((1, N_CLASS), dtype=np.float32)
    salience[0, 100] = 0.01
    frames = salience_to_frames(salience, threshold=0.03)
    assert frames[0, 0] == 0.0
    assert frames[0, 1] == pytest.approx(0.01)


def test_the_pitch_is_a_weighted_centre_not_the_loudest_bin_alone() -> None:
    salience = np.zeros((1, N_CLASS), dtype=np.float32)
    salience[0, 100] = 0.5
    salience[0, 101] = 0.4
    frames = salience_to_frames(salience, threshold=0.03)
    cents = cents_mapping()
    expected = (0.5 * cents[100] + 0.4 * cents[101]) / 0.9
    assert frames[0, 0] == pytest.approx(10.0 * 2.0 ** (expected / 1200.0), abs=1e-3)


def test_a_salience_of_the_wrong_shape_is_refused() -> None:
    with pytest.raises(ValueError):
        salience_to_frames(np.zeros((4, 10), dtype=np.float32), threshold=0.03)


def test_the_filterbank_is_one_triangle_per_band_from_30_hz_up() -> None:
    # The exact values were checked against `librosa.filters.mel(htk=True)` and
    # agree to 4e-9; librosa is not a dependency, so the invariants that make
    # those values right are what runs here. The proof that the whole pipeline
    # is right is the weights test in `test_estimator.py`.
    basis = mel_basis()
    assert basis.shape == (N_MELS, N_FFT // 2 + 1)
    assert np.all(basis >= 0.0)
    hz = np.linspace(0.0, 8000.0, N_FFT // 2 + 1)
    # One peak per band, climbing in order: no band is a copy of its neighbour.
    peaks = basis.argmax(axis=1)
    assert np.all(np.diff(peaks) > 0)
    # The 30 Hz floor is honoured, and the bands cover up to the ceiling.
    assert basis[:, hz < 25.0].max() == 0.0
    assert hz[peaks[0]] < 120.0
    assert hz[peaks[-1]] > 7000.0


def test_the_mel_spectrogram_is_the_log_of_the_clamped_power() -> None:
    mel = MelSpectrogram()
    out = mel(torch.zeros(1, 16000))
    # centre=True pads the ends, so one second is one hundred and one frames.
    assert out.shape == (1, N_MELS, 101)
    assert torch.allclose(out, torch.full_like(out, np.log(1e-5)))


def test_the_network_answers_one_salience_row_per_mel_frame() -> None:
    with torch.inference_mode():
        out = E2E()(torch.rand(1, N_MELS, 32))
    assert out.shape == (1, 32, N_CLASS)
    # The last layer is a sigmoid, so every bin is a usable confidence.
    assert float(out.min()) >= 0.0
    assert float(out.max()) <= 1.0
