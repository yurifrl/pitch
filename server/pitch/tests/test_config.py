"""The environment, as the service reads it."""

from __future__ import annotations

import pytest

from pitch.config import ConfigError, Settings


def test_refuses_to_start_without_a_secret() -> None:
    with pytest.raises(ConfigError) as raised:
        Settings.load({})
    assert "PITCH_SECRET" in str(raised.value)


def test_defaults_are_a_fifteen_minute_song_and_a_64_mb_upload() -> None:
    settings = Settings.load({"PITCH_SECRET": "s3cret", "PITCH_DEVICE": "cpu"})
    assert settings.max_audio_seconds == 900.0
    assert settings.max_upload_bytes == 64 * 1024 * 1024
    assert settings.confidence_threshold == 0.03
    assert settings.port == 8000
    assert settings.model_path == "/models/rmvpe.pt"
    assert settings.fake_model is False


def test_reads_the_caps_from_the_environment() -> None:
    settings = Settings.load(
        {
            "PITCH_SECRET": "s3cret",
            "PITCH_DEVICE": "cuda:1",
            "PITCH_MAX_UPLOAD_MB": "8",
            "PITCH_MAX_AUDIO_SECONDS": "120",
            "PITCH_CONFIDENCE_THRESHOLD": "0.5",
            "PITCH_PORT": "9000",
            "PITCH_FAKE_MODEL": "1",
        }
    )
    assert settings.device == "cuda:1"
    assert settings.max_upload_bytes == 8 * 1024 * 1024
    assert settings.max_audio_seconds == 120.0
    assert settings.confidence_threshold == 0.5
    assert settings.port == 9000
    assert settings.fake_model is True


@pytest.mark.parametrize("raw", ["zero", "-1", "0"])
def test_refuses_a_length_that_is_not_a_positive_number(raw: str) -> None:
    with pytest.raises(ConfigError) as raised:
        Settings.load({"PITCH_SECRET": "s3cret", "PITCH_MAX_AUDIO_SECONDS": raw})
    assert "PITCH_MAX_AUDIO_SECONDS" in str(raised.value)


@pytest.mark.parametrize("raw", ["0", "1", "1.5", "-0.2"])
def test_refuses_a_threshold_outside_zero_and_one(raw: str) -> None:
    with pytest.raises(ConfigError) as raised:
        Settings.load({"PITCH_SECRET": "s3cret", "PITCH_CONFIDENCE_THRESHOLD": raw})
    assert "PITCH_CONFIDENCE_THRESHOLD" in str(raised.value)


def test_refuses_the_service_link_kubernetes_puts_in_pitch_port() -> None:
    """A Service named `pitch` injects PITCH_PORT=tcp://...; the deploy must set it."""
    with pytest.raises(ConfigError) as raised:
        Settings.load({"PITCH_SECRET": "s3cret", "PITCH_PORT": "tcp://10.43.0.7:8000"})
    assert "PITCH_PORT" in str(raised.value)
