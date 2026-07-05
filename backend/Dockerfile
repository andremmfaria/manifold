# backend/Dockerfile (Node/TypeScript -- this directory was backend-node/ before the Phase H
# rename; the retired Python implementation now lives at backend-python-legacy/, see its own
# Dockerfile there)
#
# Phase H task 1 (migration plan §8): multi-stage Node build mirroring the retired Python
# Dockerfile's conventions (non-root uid 1000, healthcheck against GET /health, production
# entrypoint runs the built output, not a dev command).
#
# ONE STRUCTURAL DIFFERENCE FROM the Python image, called out explicitly rather than silently
# copied: the Python image builds a self-contained package from `context: ./backend-python-legacy`
# alone. This package cannot -- it has a REAL runtime dependency on the sibling `@manifold/api`
# npm workspace package (src/app.ts loads `@manifold/api/openapi.json` via `require()`, read by
# `express-openapi-validator` on every request, not just at codegen time). Resolving an npm
# workspace dependency requires the monorepo root in the build context, so this image is built
# with `context: .` (repo root) and `dockerfile: backend/Dockerfile` -- see
# docker-compose.yml/docker-compose.dev.yml's `backend`/`migrate` service definitions, which set
# this explicitly (Phase H task 2). `frontend/package.json` is copied alongside api/backend
# purely so `npm ci` doesn't fail on npm's "declared workspace missing" check -- frontend's own
# source is never copied in and never built here.
FROM node:26-slim AS builder
WORKDIR /app
# NOT NODE_ENV=production here (unlike the final stage below): npm honors NODE_ENV=production by
# skipping devDependencies on `npm ci`, but the build needs several -- `tsp` (api/'s TypeSpec
# compiler), `typescript`/`turbo` itself -- confirmed by actually running this build, which failed
# with "tsp: not found" until this line was removed from this stage.

COPY package.json package-lock.json turbo.json ./
COPY api/package.json api/package.json
COPY backend/package.json backend/package.json
COPY frontend/package.json frontend/package.json
RUN npm ci

COPY api/ api/
COPY backend/ backend/
# turbo resolves the full dependency graph itself (api's TypeSpec compile -> backend's
# `generate` -> backend's own `tsc` build), the same invocation already proven in
# `.github/workflows/ci.yml`'s schema-diff job -- not re-derived here. Filtered by PACKAGE NAME
# (`@manifold/backend-node`, unchanged by the directory rename -- npm workspace packages are
# matched by their package.json "name" field, not their directory path), not by directory path.
RUN npx turbo build --filter=@manifold/backend-node...

FROM node:26-slim AS final
WORKDIR /app
ENV NODE_ENV=production

ARG APP_VERSION=0.0.0
ENV MANIFOLD_VERSION=${APP_VERSION}

# Official `node` images already ship a uid-1000 user named `node` (unlike `python:3.12-slim`,
# which the Python image's `useradd -m -u 1000 manifold` has no conflict with) -- reuse it
# rather than fight the collision (`useradd -u 1000` fails outright: "UID 1000 is not unique",
# confirmed by actually running this build).
#
# `mkdir data` BEFORE the `USER node` switch (as root) matters: docker-compose.yml/dev.yml mount
# the SAME `manifold-data:/app/data` named volume this image already used pre-cutover (kept
# unchanged -- see this Dockerfile's WORKDIR choice below), and Docker initializes a brand-new
# named volume's ownership/permissions from whatever already exists at that path in the image at
# the time it's first mounted. Without a pre-existing, correctly-owned `/app/data` here, a FRESH
# volume mounts in owned by root, and the non-root `node` user gets `SQLITE_CANTOPEN` on first
# boot -- reproduced directly with `docker run` against a fresh bind mount before this line was
# added.
RUN mkdir -p /app/data && chown node:node /app/data
USER node

# Mirrors the builder's relative layout under /app so the npm-workspace symlinks
# (node_modules/@manifold/api -> ../../api, .../backend -> ../../backend) still
# resolve correctly at runtime -- only the built/runtime-needed subset of each workspace is
# copied (dist output + package.json, never src/test/scripts).
COPY --from=builder --chown=node:node /app/node_modules /app/node_modules
COPY --from=builder --chown=node:node /app/package.json /app/package.json
COPY --from=builder --chown=node:node /app/api/package.json /app/api/package.json
COPY --from=builder --chown=node:node /app/api/dist /app/api/dist
COPY --from=builder --chown=node:node /app/backend/package.json /app/backend/package.json
COPY --from=builder --chown=node:node /app/backend/dist /app/backend/dist

EXPOSE 4000

# Reads $PORT rather than hardcoding 4000: docker-compose.yml/dev.yml set `PORT=8000` for the
# `backend` service (matching the pre-existing nginx configs' `proxy_pass http://backend:8000`
# and the unchanged `"8000:8000"` port mapping, avoiding a 3-file nginx-config edit alongside
# this Dockerfile) -- a hardcoded 4000 here would report unhealthy against a correctly-running
# container listening on 8000.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||4000)+'/health').then((r)=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

# WORKDIR stays `/app` (NOT `/app/backend`) so `DATABASE_URL`'s existing relative-path
# default (`sqlite+aiosqlite:///data/manifold.db`, unchanged by Phase H task 2's compose edit)
# resolves to the SAME `/app/data` the volume is mounted at -- matching Python's pre-cutover
# convention exactly, so the swap needs no volume-path change alongside it.
CMD ["node", "backend/dist/server.js"]
