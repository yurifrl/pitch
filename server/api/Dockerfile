# syntax=docker/dockerfile:1
#
# The song server image: bun, ffmpeg, and a pinned yt-dlp.
#
# The build context is the repository root, not this folder: the service imports
# `chart/`, `timing/` and `pitch/` from the root, and copies nothing from them,
# so the same modules the scripts and the tests use are the ones that run here.
#
# yt-dlp is pinned by version and its download is checked against the release's
# own SHA2-256SUMS before it is installed; a build that cannot verify the binary
# fails rather than shipping one. YouTube breaks extractors regularly, so the
# version is meant to be bumped: `yt-dlp --version` on a working machine names
# the release, and the checksum comes with it.
#
# deno is the JavaScript runtime yt-dlp needs to solve YouTube's challenges
# (https://github.com/yt-dlp/yt-dlp/wiki/EJS). The challenge-solver scripts
# (yt-dlp-ejs) are bundled in the standalone build, so nothing is fetched at
# run time; only the runtime is missing from a bare image. The bun this image
# already has is not an option: yt-dlp treats bun as deprecated and supports it
# only up to 1.3.14, and `oven/bun:1` floats past that. deno is pinned by
# version and by the sha256 of each architecture's zip, written here rather
# than read from the release, so a swapped asset fails the build. Bump both
# together: the release publishes `<asset>.zip.sha256sum` next to each zip.
#
# Multi-arch: the standalone yt-dlp builds exist for amd64 and arm64, and the
# image is otherwise architecture-neutral, so the same Dockerfile serves the
# cluster (amd64 or arm64) and a laptop running Apple containers.
FROM oven/bun:1-debian

ARG TARGETARCH
ARG YT_DLP_VERSION=2026.11.23
ARG DENO_VERSION=2.9.9
ARG DENO_SHA256_AMD64=96d071a7efe3104f3aab665ea4cfd7be8268a9b0e1ecdb4648b0108da91dd909
ARG DENO_SHA256_ARM64=038787cef2029b4c8260abfea17bbfd7b7af2d62e023d4d629d0006848c36df1

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl ffmpeg unzip; \
    rm -rf /var/lib/apt/lists/*; \
    case "${TARGETARCH}" in \
      amd64) asset=yt-dlp_linux; deno_asset=deno-x86_64-unknown-linux-gnu.zip; deno_sha="${DENO_SHA256_AMD64}" ;; \
      arm64) asset=yt-dlp_linux_aarch64; deno_asset=deno-aarch64-unknown-linux-gnu.zip; deno_sha="${DENO_SHA256_ARM64}" ;; \
      *) echo "yt-dlp publishes no standalone build for ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    base="https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}"; \
    cd /tmp; \
    curl -fsSL -o SHA2-256SUMS "${base}/SHA2-256SUMS"; \
    curl -fsSL -o "${asset}" "${base}/${asset}"; \
    grep " ${asset}\$" SHA2-256SUMS > expected; \
    test -s expected; \
    sha256sum -c expected; \
    install -m 0755 "${asset}" /usr/local/bin/yt-dlp; \
    rm -f "${asset}" SHA2-256SUMS expected; \
    yt-dlp --version; \
    curl -fsSL -o "${deno_asset}" "https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/${deno_asset}"; \
    echo "${deno_sha}  ${deno_asset}" | sha256sum -c -; \
    unzip -q "${deno_asset}" deno; \
    install -m 0755 deno /usr/local/bin/deno; \
    rm -f "${deno_asset}" deno; \
    deno --version

WORKDIR /app

# Only the manifest and lockfile first, so a source change does not reinstall.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Every folder the server imports from. test/song-image.test.ts follows the
# imports from main.ts and fails when one of them is missing here: an image
# without it builds fine and exits at boot.
COPY chart ./chart
COPY piano ./piano
COPY pitch ./pitch
COPY service ./service
COPY timing ./timing
COPY server/api ./server/api

# The volume the deployment mounts is this folder when it mounts one; the
# default keeps a bare container working on its own.
ENV DATA_DIR=/app/data \
    PORT=8080 \
    NODE_ENV=production

RUN mkdir -p /app/data && chown -R 1000:1000 /app

# Numeric on purpose: the deployment runs with `runAsNonRoot: true`, and the
# kubelet refuses to start a container whose image names its user (like `bun`)
# instead of numbering it, because it cannot verify that name is not root. 1000
# is the uid this image's `bun` account already has.
USER 1000:1000

EXPOSE 8080

# The probe the cluster uses, from inside the container and without a secret:
# /health is registered before the gate.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["bun", "-e", "fetch('http://127.0.0.1:8080/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["bun", "server/api/main.ts"]
