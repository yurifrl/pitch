# The web build of the app, served as static files.
#
# Context: the repository root, because the app imports the repo's pure
# packages (chart/, audio/, the server's contract.ts) by relative path.
# app/Dockerfile.dockerignore keeps everything else out.
#
#   docker build -f app/Dockerfile -t pitch-web .
#
# The song server the page talks to is baked in at build time; unset, it is the
# default in app/src/settings/settings.ts, and Ajustes can still change it.
# Built once, on the runner's own architecture: the output is static files.
FROM --platform=$BUILDPLATFORM node:24-slim AS build

ARG BUN_VERSION=1.4.4
ARG EXPO_PUBLIC_PITCH_SERVER=
ENV EXPO_PUBLIC_PITCH_SERVER=${EXPO_PUBLIC_PITCH_SERVER}

# bun installs, node runs the Expo CLI.
RUN npm install --global "bun@${BUN_VERSION}"

WORKDIR /repo

COPY app/package.json app/bun.lock app/bunfig.toml app/
RUN cd app && bun install --frozen-lockfile

COPY chart chart
COPY audio audio
COPY server/api/contract.ts server/api/contract.ts
COPY app app
RUN cd app && bun run export:web

FROM nginxinc/nginx-unprivileged:1.29-alpine

COPY app/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/app/dist /usr/share/nginx/html

EXPOSE 8080
