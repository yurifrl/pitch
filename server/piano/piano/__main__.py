"""`python -m piano`: load the model, then serve.

The model is loaded before the socket opens, so the first request lands on a
service that can answer it. A model that does not load does not stop the
process: the reason is printed here, and /health and /piano answer 503 with it,
so the pod is not ready and says why instead of crash-looping. Only a setting
the service cannot run without (the secret) stops it.
"""

from __future__ import annotations

import sys

import uvicorn

from .config import ConfigError, Settings
from .pianist import PianoUnavailable
from .service import create_app, load_pianist


def main() -> int:
    try:
        settings = Settings.load()
    except ConfigError as error:
        print(f"piano: {error}", file=sys.stderr)
        return 2
    pianist = load_pianist(settings)
    if isinstance(pianist, PianoUnavailable):
        print(f"piano: no model, /health and /piano will say so: {pianist}", file=sys.stderr)
    else:
        print(
            f"piano: {type(pianist).__name__} ({pianist.composer}) on {pianist.device}"
            + (" (fake: plays silence)" if settings.fake_model else ""),
            file=sys.stderr,
        )
    uvicorn.run(create_app(settings, pianist), host=settings.host, port=settings.port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
