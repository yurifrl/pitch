# pitch-model: the RMVPE pitch line for a song, behind HTTP.
#
# Ordinary CPU. The model is 180 MB and a song's pitch line takes a few seconds
# on a couple of cores, so the image carries torch's CPU wheel: no CUDA base, no
# driver, no GPU node, and it builds for any architecture that has a wheel. The
# earlier CUDA image needed an nvidia base and a GPU node to run, which is a lot
# of machinery for one model that does not need it.
FROM python:3.12-slim

# The weights are fetched here, pinned to a commit and checked against the
# sha256 the checkpoint was published with. They are never committed: the
# repository carries code only.
ARG RMVPE_URL=https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d/rmvpe.pt
ARG RMVPE_SHA256=6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    PATH="/app/.venv/bin:$PATH" \
    PITCH_MODEL_PATH=/models/rmvpe.pt \
    PITCH_DEVICE=cpu

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# The same tool the project is developed with, at the same version CI uses.
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /usr/local/bin/uv

WORKDIR /app

# Dependencies first, so editing the code does not reinstall torch.
#
# No --frozen and no lock file: pyproject pins the CPU index and names the
# platforms it resolves for, so resolving here produces the wheel this image
# runs. A lock resolved on the owner's Mac recorded macOS wheels and no linux
# one, and that is precisely how the build failed; the lock is therefore
# generated on the platform that runs it (here and in CI) and never committed.
COPY pyproject.toml ./
RUN uv sync --no-dev --no-install-project

COPY pitch_model ./pitch_model
RUN uv sync --no-dev

RUN mkdir -p /models \
 && curl -fsSL "$RMVPE_URL" -o /models/rmvpe.pt \
 && echo "$RMVPE_SHA256  /models/rmvpe.pt" | sha256sum -c -

# Nothing in the service writes to disk, and the weights are read-only.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin pitch
USER 1000

EXPOSE 8000
# The secret is required, so the container refuses to start without one.
CMD ["python", "-m", "pitch_model"]
