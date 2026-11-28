# syntax=docker/dockerfile:1
#
# The service image. Build from the repository root:
#   docker build -t corvane-order-desk:0.1.0 app
#
# The base is pinned by version and by digest: the tag says what it is, the
# digest makes the build reproducible. docs/upgrade-and-rollback.md says how to
# move the pin.

# ---- build: only what runs, and a syntax check of every module ---------------
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build
WORKDIR /build
COPY package.json ./package.json
COPY src ./src
COPY public ./public
# No install step: the service has no dependencies. With dependencies, copy the
# lockfile here and run `npm ci --omit=dev --ignore-scripts` in this stage only.
RUN for f in src/*.mjs; do node --check "$f"; done

# ---- runtime: no package manager, no build tools, code owned by root ---------
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS runtime
# npm and yarn are not needed to run the service; removing them leaves fewer
# binaries in the image for anyone who gets in.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
           /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
# Files stay owned by root: the process can read its code but never rewrite it.
COPY --from=build /build/package.json ./package.json
COPY --from=build /build/src ./src
COPY --from=build /build/public ./public
# The image's own unprivileged user (uid 1000).
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "src/healthcheck.mjs"]
STOPSIGNAL SIGTERM
CMD ["node", "src/main.mjs"]
