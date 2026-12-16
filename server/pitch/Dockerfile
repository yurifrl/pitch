# pitch: the RMVPE pitch line and a Pop2Piano piano cover for a song, behind HTTP.
#
# Ordinary CPU. The model is 180 MB and a song's pitch line takes a few seconds
# on a couple of cores, so the image carries torch's CPU wheel: no CUDA base, no
# driver, no GPU node, and it builds for any architecture that has a wheel. The
# earlier CUDA image needed an nvidia base and a GPU node to run, which is a lot
# of machinery for one model that does not need it.

# Everything the service reads but the repository never carries: weights and
# the soundfont. Each is pinned (a commit, a dated release) and checked against
# its sha256. Fetched in a stage of its own so the download and unpacking tools
# stay out of the image.
FROM python:3.12-slim AS assets

ARG TARGETARCH
ARG RMVPE_URL=https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d/rmvpe.pt
ARG RMVPE_SHA256=6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193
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

RUN mkdir -p /models \
 && curl -fsSL "$RMVPE_URL" -o /models/rmvpe.pt \
 && echo "$RMVPE_SHA256  /models/rmvpe.pt" | sha256sum -c -

# The piano only on amd64: essentia, which Pop2Piano's processor needs for the
# beats, publishes nothing for linux aarch64 (see pyproject.toml), so that image
# skips these 290 MB and its /piano says why it cannot play.
# Every file of the snapshot, by name and sha256; the build fetches exactly these.
COPY pop2piano.sha256 /tmp/pop2piano.sha256
RUN if [ "$TARGETARCH" = "arm64" ]; then exit 0; fi \
 && mkdir -p /models/pop2piano && cd /models/pop2piano \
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

# The models are all in the image: the Hugging Face libraries are told not to
# go looking for updates, which would hang on a closed network. librosa and
# resampy compile with numba and cache the result; the venv is read-only to the
# service's user, so that cache goes where it can write.
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    PATH="/app/.venv/bin:$PATH" \
    PITCH_WEIGHTS_PATH=/models/rmvpe.pt \
    PITCH_PIANO_MODEL_PATH=/models/pop2piano \
    PITCH_PIANO_SOUNDFONT_PATH=/models/piano.sf2 \
    PITCH_DEVICE=cpu \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    NUMBA_CACHE_DIR=/tmp/numba

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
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

COPY pitch ./pitch
RUN uv sync --no-dev

COPY --from=assets /models /models

# Nothing in the service writes to disk but temporary files, and the weights
# are read-only.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin pitch
USER 1000

EXPOSE 8000
# The secret is required, so the container refuses to start without one.
CMD ["python", "-m", "pitch"]
