"""Everything the service reads from the environment, in one place."""

from __future__ import annotations

import os
from dataclasses import dataclass

from songcore.config import ConfigError, device, flag, fraction, port, positive_int, required

__all__ = ["ConfigError", "Settings"]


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

    @staticmethod
    def load(env: dict[str, str] | None = None) -> "Settings":
        source = dict(os.environ if env is None else env)
        return Settings(
            secret=required(source, "PITCH_SECRET"),
            model_path=source.get("PITCH_WEIGHTS_PATH", "/models/rmvpe.pt"),
            device=device(source, "PITCH_DEVICE"),
            max_upload_bytes=positive_int(source, "PITCH_MAX_UPLOAD_MB", 64) * 1024 * 1024,
            # A song longer than fifteen minutes is not a song this app sings.
            max_audio_seconds=float(positive_int(source, "PITCH_MAX_AUDIO_SECONDS", 900)),
            confidence_threshold=fraction(source, "PITCH_CONFIDENCE_THRESHOLD", 0.03),
            fake_model=flag(source, "PITCH_FAKE_MODEL"),
            port=port(source, "PITCH_PORT"),
        )
