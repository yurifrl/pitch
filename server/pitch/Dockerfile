# pitch: the RMVPE pitch line for a song, behind HTTP.
#
# Built from server/, not server/pitch/: the service depends on ../core (the
# layer it shares with the piano service) through a uv path source, and a build
# context cannot reach outside itself.
#
#   docker build -f server/pitch/Dockerfile server
#
# Ordinary CPU. The model is 180 MB and a song's pitch line takes a few seconds
# on a couple of cores, so the image carries torch's CPU wheel: no CUDA base, no
# driver, no GPU node, and it builds for any architecture that has a wheel. The
# earlier CUDA image needed an nvidia base and a GPU node to run, which is a lot
# of machinery for one model that does not need it.

# The weights, pinned to a commit and checked against their sha256, in a stage
# of their own so the download tools stay out of the image.
FROM python:3.12-slim AS assets

ARG RMVPE_URL=https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d/rmvpe.pt
ARG RMVPE_SHA256=6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /models \
 && curl -fsSL "$RMVPE_URL" -o /models/rmvpe.pt \
 && echo "$RMVPE_SHA256  /models/rmvpe.pt" | sha256sum -c -

FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    PATH="/app/pitch/.venv/bin:$PATH" \
    PITCH_WEIGHTS_PATH=/models/rmvpe.pt \
    PITCH_DEVICE=cpu

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# The same tool the project is developed with, at the same version CI uses.
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /usr/local/bin/uv

# The same layout as the repository, so `../core` resolves as it does locally.
WORKDIR /app/pitch

# Dependencies first, so editing the code does not reinstall torch. Only the
# two manifests: uv reads the shared package's dependencies from its static
# pyproject, so neither package's source is needed yet, and editing either one
# leaves this layer cached.
#
# No --frozen and no lock file: pyproject pins the CPU index and names the
# platforms it resolves for, so resolving here produces the wheel this image
# runs. A lock resolved on the owner's Mac recorded macOS wheels and no linux
# one, and that is precisely how the build failed; the lock is therefore
# generated on the platform that runs it (here and in CI) and never committed.
COPY core/pyproject.toml /app/core/pyproject.toml
COPY pitch/pyproject.toml ./
RUN uv sync --no-dev --no-install-project --no-install-package songcore

COPY core/songcore /app/core/songcore
COPY pitch/pitch ./pitch
RUN uv sync --no-dev

COPY --from=assets /models /models

# Nothing in the service writes to disk but temporary files, and the weights
# are read-only.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin pitch
USER 1000

EXPOSE 8000
# The secret is required, so the container refuses to start without one.
CMD ["python", "-m", "pitch"]
