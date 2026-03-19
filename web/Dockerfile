# syntax=docker/dockerfile:1.6

# =============================================================================
#  deps — shared layer.  Only the lockfile goes in, so this is cached
#  across all source edits.  Invalidates iff package-lock.json changes.
# =============================================================================
FROM node:20-alpine AS deps

WORKDIR /app

# dumb-init: PID-1 signal forwarding.  Without it, `docker compose stop`
# sends SIGTERM to PID 1 (node), node ignores it by default, and you wait
# the full 10s grace period for SIGKILL.  Tiny binary, big QoL.
RUN apk add --no-cache dumb-init

COPY package.json package-lock.json ./
RUN npm ci


# =============================================================================
#  dev — hot-reload dev server.
#
#  Source is NOT baked into this image.  It arrives via bind mount from
#  docker-compose.yml.  The image provides the runtime + deps only.
#
#  node_modules IS baked in.  Compose layers an anonymous volume over
#  /app/node_modules so the (incompatible, darwin-native) host copy
#  doesn't shadow it through the bind mount.
# =============================================================================
FROM deps AS dev

ENV NODE_ENV=development \
    IN_DOCKER=1

EXPOSE 5442

ENTRYPOINT ["dumb-init", "--"]
CMD ["npm", "run", "dev"]


# =============================================================================
#  build — compile to static assets.
#
#  Everything except the lockfile install is downstream of `COPY . .`,
#  so source edits → only this stage and below rebuild.
# =============================================================================
FROM deps AS build

ENV NODE_ENV=production

COPY . .

# `npm run build` = `tsc -b && vite build`.  The tsc pass is the gate
# that fails the image build on type errors — deliberate.  A broken
# build should never produce a deployable image.
RUN npm run build


# =============================================================================
#  prod — minimal static-file server.
#
#  No node, no npm, no source.  Just nginx + the dist/ bundle.  Final
#  image is ~25 MB.  Runs unprivileged (nginx-unprivileged base drops
#  root and binds :8080 instead of :80).
# =============================================================================
FROM nginxinc/nginx-unprivileged:stable-alpine AS prod

COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080
