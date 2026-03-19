# syntax=docker/dockerfile:1.6
#
# One image, two entrypoints.
#
# The api service and the worker service both build from this file;
# docker-compose just sets a different `command`. That's deliberate —
# worker tasks import from chess_engine AND from chess_api (game_service,
# db, models), so a separate worker image would be a near-exact duplicate.
# Shared image = one build, one pip-resolve, always in sync.

FROM python:3.12-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Build tools: bcrypt (passlib) has a native extension. slim lacks gcc.
# We install, build wheels, then strip the toolchain in a later layer
# if this ever matters for size — it doesn't at MVP.
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential \
 && rm -rf /var/lib/apt/lists/*


# -----------------------------------------------------------------------------
#  deps — install both packages editable.  Changes to either pyproject
#  invalidate from here; source-only edits keep this layer cached.
# -----------------------------------------------------------------------------
FROM base AS deps

# Engine first — it has no local deps.
COPY engine/pyproject.toml ./engine/
COPY engine/chess_engine ./engine/chess_engine
RUN pip install -e ./engine

# API second — depends on chess_engine (now importable).
COPY api/pyproject.toml ./api/
COPY api/chess_api ./api/chess_api
RUN pip install -e ./api


# -----------------------------------------------------------------------------
#  runtime — the actual image.
#
#  In dev compose we bind-mount the source on top of /app/{engine,api}
#  and the editable install picks it up (that's the point of -e).  The
#  image-baked copy is the fallback for when no bind-mount is attached.
# -----------------------------------------------------------------------------
FROM deps AS runtime

# Default cmd is the API. Compose overrides for the worker.
CMD ["uvicorn", "chess_api.main:app", "--host", "0.0.0.0", "--port", "8000"]
