"""Everything the service reads from the environment, in one place."""

from __future__ import annotations

import os
from dataclasses import dataclass

from songcore.config import ConfigError, device, flag, port, positive_int, required

__all__ = ["ConfigError", "Settings"]


@dataclass(frozen=True)
class Settings:
    """The knobs, resolved once at startup."""

    secret: str
    model_path: str
    soundfont_path: str
    composer: str
    device: str
    max_upload_bytes: int
    max_audio_seconds: float
    fake_model: bool
    host: str
    port: int

    @staticmethod
    def load(env: dict[str, str] | None = None) -> "Settings":
        source = dict(os.environ if env is None else env)
        return Settings(
            secret=required(source, "PIANO_SECRET"),
            # A local Pop2Piano snapshot (config, vocab, weights) and the
            # soundfont, as the image bakes them; nothing is fetched at runtime.
            model_path=source.get("PIANO_MODEL_PATH", "/models/pop2piano"),
            soundfont_path=source.get("PIANO_SOUNDFONT_PATH", "/models/piano.sf2"),
            # The arranger style the owner picked by ear among the model's 21.
            composer=source.get("PIANO_COMPOSER", "") or "composer7",
            device=device(source, "PIANO_DEVICE"),
            max_upload_bytes=positive_int(source, "PIANO_MAX_UPLOAD_MB", 64) * 1024 * 1024,
            # The same fifteen minutes the note service accepts.
            max_audio_seconds=float(positive_int(source, "PIANO_MAX_AUDIO_SECONDS", 900)),
            fake_model=flag(source, "PIANO_FAKE_MODEL"),
            host=source.get("PIANO_HOST", "") or "0.0.0.0",
            port=port(source, "PIANO_PORT"),
        )
