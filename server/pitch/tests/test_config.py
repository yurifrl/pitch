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
    assert settings.piano_model_path == "/models/pop2piano"
    assert settings.piano_soundfont_path == "/models/piano.sf2"
    assert settings.piano_composer == "composer7"


def test_the_piano_can_point_at_local_files_or_be_switched_off() -> None:
    local = Settings.load(
        {
            "PITCH_SECRET": "s3cret",
            "PITCH_DEVICE": "cpu",
            "PITCH_PIANO_MODEL_PATH": "/Users/me/.cache/pop2piano",
            "PITCH_PIANO_SOUNDFONT_PATH": "/Users/me/piano.sf2",
            "PITCH_PIANO_COMPOSER": "composer1",
        }
    )
    assert local.piano_model_path == "/Users/me/.cache/pop2piano"
    assert local.piano_soundfont_path == "/Users/me/piano.sf2"
    assert local.piano_composer == "composer1"
    off = Settings.load({"PITCH_SECRET": "s3cret", "PITCH_DEVICE": "cpu", "PITCH_PIANO_MODEL_PATH": ""})
    assert off.piano_model_path == ""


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
