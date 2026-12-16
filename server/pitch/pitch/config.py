"""Everything the service reads from the environment, in one place."""

from __future__ import annotations

import os
from dataclasses import dataclass

# The one place a missing or malformed setting is reported.
class ConfigError(RuntimeError):
    """A setting the service cannot run without is missing or unusable."""


def _positive_int(env: dict[str, str], name: str, default: int) -> int:
    raw = env.get(name)
    if raw is None or raw == "":
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise ConfigError(f"{name} must be a whole number, got {raw!r}") from error
    if value <= 0:
        raise ConfigError(f"{name} must be greater than zero, got {value}")
    return value


def _fraction(env: dict[str, str], name: str, default: float) -> float:
    raw = env.get(name)
    if raw is None or raw == "":
        return default
    try:
        value = float(raw)
    except ValueError as error:
        raise ConfigError(f"{name} must be a number, got {raw!r}") from error
    if not 0.0 < value < 1.0:
        raise ConfigError(f"{name} must sit between 0 and 1, got {value}")
    return value


def _device(env: dict[str, str]) -> str:
    """`cuda` when there is a card, `cpu` when there is not, unless told."""
    raw = env.get("PITCH_DEVICE")
    if raw:
        return raw
    import torch

    return "cuda" if torch.cuda.is_available() else "cpu"


@dataclass(frozen=True)
class Settings:
    """The knobs, resolved once at startup."""

    secret: str
    model_path: str
    device: str
    max_upload_bytes: int
    max_audio_seconds: float
    confidence_threshold: float
    fake_model: bool
    port: int
    # The piano cover. Empty paths switch it off; paths that do not exist leave
    # it off too, and /health says which. Either way /pitch is unaffected.
    piano_model_path: str
    piano_soundfont_path: str
    piano_composer: str

    @staticmethod
    def load(env: dict[str, str] | None = None) -> "Settings":
        source = dict(os.environ if env is None else env)
        secret = source.get("PITCH_SECRET", "")
        if secret == "":
            raise ConfigError("PITCH_SECRET is not set; the service refuses to guess one")
        max_upload_mb = _positive_int(source, "PITCH_MAX_UPLOAD_MB", 64)
        return Settings(
            secret=secret,
            model_path=source.get("PITCH_WEIGHTS_PATH", "/models/rmvpe.pt"),
            device=_device(source),
            max_upload_bytes=max_upload_mb * 1024 * 1024,
            # A song longer than fifteen minutes is not a song this app sings.
            max_audio_seconds=float(_positive_int(source, "PITCH_MAX_AUDIO_SECONDS", 900)),
            confidence_threshold=_fraction(source, "PITCH_CONFIDENCE_THRESHOLD", 0.03),
            fake_model=source.get("PITCH_FAKE_MODEL", "") not in ("", "0", "false"),
            port=_positive_int(source, "PITCH_PORT", 8000),
            # A local Pop2Piano snapshot (config, vocab, weights), as the image
            # bakes it; nothing is fetched at runtime.
            piano_model_path=source.get("PITCH_PIANO_MODEL_PATH", "/models/pop2piano"),
            piano_soundfont_path=source.get("PITCH_PIANO_SOUNDFONT_PATH", "/models/piano.sf2"),
            # The arranger style the owner picked by ear among the model's 21.
            piano_composer=source.get("PITCH_PIANO_COMPOSER", "") or "composer7",
        )
