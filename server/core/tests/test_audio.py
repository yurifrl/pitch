"""Decoding an upload with ffmpeg, and refusing the ones that break a cap."""

from __future__ import annotations

import io
import wave

import numpy as np
import pytest

from songcore import audio
from songcore.audio import AudioError, AudioTooLong, decode_to_pcm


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
    pcm = decode_to_pcm(wav_bytes(1.0), max_seconds=10.0, sample_rate=16000)
    assert pcm.dtype == np.float32
    assert pcm.size == pytest.approx(16000, abs=2)
    assert float(np.max(np.abs(pcm))) == pytest.approx(0.5, abs=0.02)


def test_bytes_that_are_not_audio_are_refused_with_what_ffmpeg_said() -> None:
    with pytest.raises(AudioError) as raised:
        decode_to_pcm(b"this is not a song", max_seconds=10.0, sample_rate=16000)
    assert "ffmpeg" in str(raised.value)


def test_audio_past_the_length_cap_is_refused_rather_than_truncated() -> None:
    with pytest.raises(AudioTooLong):
        decode_to_pcm(wav_bytes(2.0), max_seconds=0.5, sample_rate=16000)


def test_a_decode_that_outlives_the_deadline_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    """A crafted upload can stall ffmpeg with its output open; the deadline ends it."""
    monkeypatch.setattr(audio, "DECODE_TIMEOUT_SECONDS", 0.0)
    with pytest.raises(AudioError) as raised:
        decode_to_pcm(wav_bytes(0.1), max_seconds=10.0, sample_rate=16000)
    assert "did not finish" in str(raised.value)



def test_the_audio_is_resampled_to_the_rate_asked_for() -> None:
    pcm = decode_to_pcm(wav_bytes(1.0), max_seconds=10.0, sample_rate=44100)
    assert pcm.size == pytest.approx(44100, abs=2)


def test_an_empty_upload_is_refused_without_running_ffmpeg() -> None:
    with pytest.raises(AudioError, match="empty"):
        decode_to_pcm(b"", max_seconds=10.0, sample_rate=16000)
