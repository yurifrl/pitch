# piano: a Pop2Piano piano cover of a song, behind HTTP.
#
# Built from server/, not server/piano/: the service depends on ../core (the
# layer it shares with the note service) through a uv path source, and a build
# context cannot reach outside itself.
#
#   docker build --platform linux/amd64 -f server/piano/Dockerfile server
#
# linux/amd64 only. Pop2Piano's processor finds the beats with essentia, which
# publishes nothing for linux/arm64, and the model's libraries roughly double
# an image's size. That is why this is a service of its own: the note service
# stays small and multi-arch, and when the cluster has no amd64 node only the
# piano is down.

# Everything the service reads but the repository never carries: the weights
# and the soundfont. Each is pinned (a commit, a dated release) and checked
# against its sha256. Fetched in a stage of its own so the download and
# unpacking tools stay out of the image.
FROM python:3.12-slim AS assets

# sweetcocoa/pop2piano at refs/pr/8: the main commit's files plus the Hub's
# safetensors conversion of its weights, which is what transformers loaded in
# the proof of concept, and which loads without unpickling anything.
ARG POP2PIANO_URL=https://huggingface.co/sweetcocoa/pop2piano/resolve/f710031bdf2baba34134701d6e456c46c5fd4f47
# UprightPianoKW, CC0, from FreePats. The archive is checked, then the font in it.
ARG SOUNDFONT_URL=https://freepats.zenvoid.org/Piano/UprightPianoKW/UprightPianoKW-SF2-20220221.7z
ARG SOUNDFONT_ARCHIVE_SHA256=17c084c6e4205233dc49b34e4bc44a9b2d7c7a2c02b04729ecda77079b07c826
ARG SOUNDFONT_SHA256=d9f5157720963671906727ca2e12b3293fd822c831bb0de477dd1c5f3ad37108

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl libarchive-tools \
 && rm -rf /var/lib/apt/lists/*

# Every file of the snapshot, by name and sha256; the build fetches exactly these.
COPY piano/pop2piano.sha256 /tmp/pop2piano.sha256
RUN mkdir -p /models/pop2piano && cd /models/pop2piano \
 && for file in $(awk '{print $2}' /tmp/pop2piano.sha256); do \
      curl -fsSL "$POP2PIANO_URL/$file" -o "$file" || exit 1; \
    done \
 && sha256sum -c /tmp/pop2piano.sha256 \
 && curl -fsSL "$SOUNDFONT_URL" -o /tmp/soundfont.7z \
 && echo "$SOUNDFONT_ARCHIVE_SHA256  /tmp/soundfont.7z" | sha256sum -c - \
 && bsdtar -xOf /tmp/soundfont.7z '*/UprightPianoKW-20220221.sf2' > /models/piano.sf2 \
 && echo "$SOUNDFONT_SHA256  /models/piano.sf2" | sha256sum -c - \
 && rm /tmp/soundfont.7z

FROM python:3.12-slim

# The model is in the image: the Hugging Face libraries are told not to go
# looking for updates, which would hang on a closed network. librosa and
# resampy compile with numba and cache the result; the venv is read-only to the
# service's user, so that cache goes where it can write.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    PATH="/app/piano/.venv/bin:$PATH" \
    PIANO_MODEL_PATH=/models/pop2piano \
    PIANO_SOUNDFONT_PATH=/models/piano.sf2 \
    PIANO_DEVICE=cpu \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    NUMBA_CACHE_DIR=/tmp/numba

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# The same tool the project is developed with, at the same version CI uses.
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /usr/local/bin/uv

# The same layout as the repository, so `../core` resolves as it does locally.
WORKDIR /app/piano

# Dependencies first, so editing the code does not reinstall torch and
# transformers. Only the two manifests: uv reads the shared package's
# dependencies from its static pyproject, so neither package's source is needed
# yet, and editing either one leaves this layer cached.
#
# No --frozen and no lock file, as in the note service: the lock is resolved on
# the platform that runs it (here and in CI) and never committed.
COPY core/pyproject.toml /app/core/pyproject.toml
COPY piano/pyproject.toml ./
RUN uv sync --no-dev --no-install-project --no-install-package songcore

COPY core/songcore /app/core/songcore
COPY piano/piano ./piano
RUN uv sync --no-dev

COPY --from=assets /models /models

# Nothing in the service writes to disk but temporary files (and numba's
# cache), and the model is read-only.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin piano
USER 1000

EXPOSE 8000
# The secret is required, so the container refuses to start without one.
CMD ["python", "-m", "piano"]
