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
# Multi-arch: the standalone yt-dlp builds exist for amd64 and arm64, and the
# image is otherwise architecture-neutral, so the same Dockerfile serves the
# cluster (amd64 or arm64) and a laptop running Apple containers.
FROM oven/bun:1-debian

ARG TARGETARCH
ARG YT_DLP_VERSION=2026.11.23

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl ffmpeg; \
    rm -rf /var/lib/apt/lists/*; \
    case "${TARGETARCH}" in \
      amd64) asset=yt-dlp_linux ;; \
      arm64) asset=yt-dlp_linux_aarch64 ;; \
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
    yt-dlp --version

WORKDIR /app

# Only the manifest and lockfile first, so a source change does not reinstall.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY chart ./chart
COPY pitch ./pitch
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
