"""Encoding the rendered piano: exactly as long as the song, and normalised."""

from __future__ import annotations

import numpy as np
import pytest
from songcore.audio import AudioError, decode_to_pcm

from piano.encode import encode_mp3


# 288.16 s is the length that once came back 40 ms short, when the trim was
# by time instead of by sample.
@pytest.mark.parametrize("seconds", [0.3, 3.0, 288.16])
def test_an_encoded_mp3_is_exactly_as_long_as_its_samples_and_normalised(seconds: float) -> None:
    rate = 44100
    times = np.arange(int(seconds * rate), dtype=np.float32) / rate
    quiet = (0.01 * np.sin(2 * np.pi * 440.0 * times)).astype(np.float32)
    mp3 = encode_mp3(np.stack([quiet, quiet], axis=1), sample_rate=rate)
    assert mp3[:3] == b"ID3" or mp3[0] == 0xFF
    back = decode_to_pcm(mp3, max_seconds=600.0, sample_rate=rate)
    assert len(back) == len(quiet)
    # A tone at -40 dBFS comes back much louder: the loudness pass ran.
    assert float(np.max(np.abs(back))) > 0.1


def test_samples_that_are_not_stereo_are_refused() -> None:
    with pytest.raises(AudioError):
        encode_mp3(np.zeros(100, dtype=np.float32), sample_rate=44100)


def test_pure_silence_encodes_to_silence_of_the_same_length() -> None:
    """loudnorm cannot measure silence; a song the model left empty still encodes."""
    mp3 = encode_mp3(np.zeros((44100, 2), dtype=np.float32), sample_rate=44100)
    back = decode_to_pcm(mp3, max_seconds=60.0, sample_rate=44100)
    assert len(back) / 44100 == pytest.approx(1.0, abs=0.005)
    assert float(np.max(np.abs(back))) < 1e-3
