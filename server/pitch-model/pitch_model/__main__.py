"""`python -m pitch_model`: load the model, then serve.

The model is loaded before the socket opens, so the first request lands on a
service that can answer it, and a missing checkpoint fails loudly at startup
instead of on the owner's first song.
"""

from __future__ import annotations

import sys

import uvicorn

from .config import ConfigError, Settings
from .service import create_app, load_estimator


def main() -> int:
    try:
        settings = Settings.load()
    except ConfigError as error:
        print(f"pitch-model: {error}", file=sys.stderr)
        return 2
    estimator = load_estimator(settings)
    app = create_app(settings, estimator)
    print(
        f"pitch-model: {type(estimator).__name__} on {estimator.device}"
        + (" (fake: returns no pitch)" if settings.fake_model else ""),
        file=sys.stderr,
    )
    uvicorn.run(app, host="0.0.0.0", port=int(settings.port))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
