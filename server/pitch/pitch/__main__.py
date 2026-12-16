"""`python -m pitch`: load the models, then serve.

The models are loaded before the socket opens, so the first request lands on a
service that can answer it, and a missing pitch checkpoint fails loudly at
startup instead of on the owner's first song. A missing piano does not stop the
service: it is said here, in /health, and in /piano's refusal.
"""

from __future__ import annotations

import sys

import uvicorn

from .config import ConfigError, Settings
from .piano import PianoUnavailable
from .service import create_app, load_estimator, load_pianist


def main() -> int:
    try:
        settings = Settings.load()
    except ConfigError as error:
        print(f"pitch: {error}", file=sys.stderr)
        return 2
    estimator = load_estimator(settings)
    pianist = load_pianist(settings)
    app = create_app(settings, estimator, pianist)
    print(
        f"pitch: {type(estimator).__name__} on {estimator.device}"
        + (" (fake: returns no pitch)" if settings.fake_model else ""),
        file=sys.stderr,
    )
    if isinstance(pianist, PianoUnavailable):
        print(f"pitch: no piano, /piano will refuse: {pianist}", file=sys.stderr)
    else:
        print(
            f"pitch: piano {type(pianist).__name__} ({pianist.composer}) on {pianist.device}"
            + (" (fake: plays silence)" if settings.fake_model else ""),
            file=sys.stderr,
        )
    uvicorn.run(app, host="0.0.0.0", port=int(settings.port))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
