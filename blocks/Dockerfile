# syntax=docker/dockerfile:1.6

# =============================================================================
#  deps — shared layer.  Only the lockfile goes in; cached across all
#  source edits.  Invalidates iff package-lock.json changes.
#
#  Identical pattern to ../web/Dockerfile.  The prod stage is omitted
#  — blocks is frontend-only dev for now, no nginx.conf to ship, no
#  backend to sit behind.  When the server phase lands, copy the
#  build+prod stages from web/Dockerfile verbatim.
# =============================================================================
FROM node:20-alpine AS deps

WORKDIR /app

# PID-1 signal forwarding so `docker compose stop` actually stops
# instead of waiting out the 10s SIGKILL grace period.
RUN apk add --no-cache dumb-init

COPY package.json package-lock.json ./
RUN npm ci


# =============================================================================
#  dev — hot-reload dev server.
#
#  Source is NOT baked in — it arrives via bind mount from compose.
#  node_modules IS baked in; compose masks the host's darwin-native
#  copy with an anonymous volume at /app/node_modules.
# =============================================================================
FROM deps AS dev

ENV NODE_ENV=development \
    IN_DOCKER=1

EXPOSE 5477

ENTRYPOINT ["dumb-init", "--"]
CMD ["npm", "run", "dev"]
