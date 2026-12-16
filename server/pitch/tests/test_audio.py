"""Decoding an upload with ffmpeg, and refusing the ones that break a cap."""

from __future__ import annotations

import io
import wave

import numpy as np
import pytest

from pitch import audio
from pitch.audio import AudioError, AudioTooLong, decode_to_pcm, encode_mp3


def wav_bytes(seconds: float, rate: int = 16000) -> bytes:
    """A mono 16-bit sine at 440 Hz, as a phone or a download would hand it over."""
    frames = int(seconds * rate)
    samples = (0.5 * np.sin(2 * np.pi * 440.0 * np.arange(frames) / rate) * 32767).astype("<i2")
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(samples.tobytes())
    return buffer.getvalue()


def test_a_one_second_wav_comes_back_as_sixteen_thousand_samples() -> None:
    pcm = decode_to_pcm(wav_bytes(1.0), max_seconds=10.0)
    assert pcm.dtype == np.float32
    assert pcm.size == pytest.approx(16000, abs=2)
    assert float(np.max(np.abs(pcm))) == pytest.approx(0.5, abs=0.02)


def test_bytes_that_are_not_audio_are_refused_with_what_ffmpeg_said() -> None:
    with pytest.raises(AudioError) as raised:
        decode_to_pcm(b"this is not a song", max_seconds=10.0)
    assert "ffmpeg" in str(raised.value)


def test_audio_past_the_length_cap_is_refused_rather_than_truncated() -> None:
    with pytest.raises(AudioTooLong):
        decode_to_pcm(wav_bytes(2.0), max_seconds=0.5)


def test_a_decode_that_outlives_the_deadline_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """A crafted upload can stall ffmpeg with its output open; the deadline ends it."""
    monkeypatch.setattr(audio, "DECODE_TIMEOUT_SECONDS", 0.0)
    with pytest.raises(AudioError) as raised:
        decode_to_pcm(wav_bytes(0.1), max_seconds=10.0)
    assert "did not finish" in str(raised.value)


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
