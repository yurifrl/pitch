# pitch-model: the RMVPE pitch line for a song, behind HTTP.
#
# The base is CUDA 12.0 because that is the version the cluster's device plugin
# is known to work with (a 12.5 base image is documented not to). torch ships
# its own CUDA runtime libraries inside the wheel, so the node's real
# requirement is a driver new enough for that runtime; the base image only
# supplies the userspace the plugin and ffmpeg need.
FROM nvidia/cuda:12.0.1-runtime-ubuntu22.04

# The weights are fetched here, pinned to a commit and checked against the
# sha256 the checkpoint was published with. They are never committed: the
# repository carries code only.
ARG RMVPE_URL=https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d/rmvpe.pt
ARG RMVPE_SHA256=6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_PYTHON_INSTALL_DIR=/opt/python \
    PATH="/app/.venv/bin:$PATH" \
    PITCH_MODEL_PATH=/models/rmvpe.pt

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# The same tool the project is developed with, so the image installs the
# committed lock file rather than inventing a second dependency story.
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /usr/local/bin/uv

# Ubuntu 22.04 ships Python 3.10; the project needs 3.12, so uv fetches one
# into /opt/python and builds the virtualenv from it.
WORKDIR /app

# Dependencies first, so editing the code does not reinstall torch.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project

COPY pitch_model ./pitch_model
RUN uv sync --frozen --no-dev

RUN mkdir -p /models \
 && curl -fsSL "$RMVPE_URL" -o /models/rmvpe.pt \
 && echo "$RMVPE_SHA256  /models/rmvpe.pt" | sha256sum -c -

# Nothing in the service writes to disk, and the weights are read-only.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin pitch
USER 1000

EXPOSE 8000
# The secret is required, so the container refuses to start without one.
CMD ["python", "-m", "pitch_model"]
