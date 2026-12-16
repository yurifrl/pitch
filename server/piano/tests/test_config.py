"""The environment, as the piano service reads it."""

from __future__ import annotations

import pytest

from piano.config import ConfigError, Settings


def test_refuses_to_start_without_a_secret() -> None:
    with pytest.raises(ConfigError) as raised:
        Settings.load({})
    assert "PIANO_SECRET" in str(raised.value)


def test_defaults_are_the_baked_files_a_fifteen_minute_song_and_a_64_mb_upload() -> None:
    settings = Settings.load({"PIANO_SECRET": "s3cret", "PIANO_DEVICE": "cpu"})
    assert settings.model_path == "/models/pop2piano"
    assert settings.soundfont_path == "/models/piano.sf2"
    assert settings.composer == "composer7"
    assert settings.device == "cpu"
    assert settings.max_audio_seconds == 900.0
    assert settings.max_upload_bytes == 64 * 1024 * 1024
    assert settings.host == "0.0.0.0"
    assert settings.port == 8000
    assert settings.fake_model is False


def test_reads_every_setting_from_the_environment() -> None:
    settings = Settings.load(
        {
            "PIANO_SECRET": "s3cret",
            "PIANO_MODEL_PATH": "/Users/me/.cache/pop2piano",
            "PIANO_SOUNDFONT_PATH": "/Users/me/piano.sf2",
            "PIANO_COMPOSER": "composer1",
            "PIANO_DEVICE": "mps",
            "PIANO_MAX_UPLOAD_MB": "8",
            "PIANO_MAX_AUDIO_SECONDS": "120",
            "PIANO_HOST": "127.0.0.1",
            "PIANO_PORT": "9001",
            "PIANO_FAKE_MODEL": "1",
        }
    )
    assert settings.model_path == "/Users/me/.cache/pop2piano"
    assert settings.soundfont_path == "/Users/me/piano.sf2"
    assert settings.composer == "composer1"
    assert settings.device == "mps"
    assert settings.max_upload_bytes == 8 * 1024 * 1024
    assert settings.max_audio_seconds == 120.0
    assert settings.host == "127.0.0.1"
    assert settings.port == 9001
    assert settings.fake_model is True


def test_an_empty_composer_is_the_default_one() -> None:
    assert Settings.load({"PIANO_SECRET": "s", "PIANO_DEVICE": "cpu", "PIANO_COMPOSER": ""}).composer == "composer7"


def test_refuses_the_service_link_kubernetes_puts_in_piano_port() -> None:
    """A Service named `piano` injects PIANO_PORT=tcp://...; the deploy must set it."""
    with pytest.raises(ConfigError) as raised:
        Settings.load({"PIANO_SECRET": "s3cret", "PIANO_PORT": "tcp://10.43.0.9:8000"})
    assert "PIANO_PORT" in str(raised.value)


@pytest.mark.parametrize("name", ["PIANO_MAX_AUDIO_SECONDS", "PIANO_MAX_UPLOAD_MB"])
def test_refuses_a_cap_that_is_not_a_positive_number(name: str) -> None:
    with pytest.raises(ConfigError, match=name):
        Settings.load({"PIANO_SECRET": "s3cret", "PIANO_DEVICE": "cpu", name: "0"})
