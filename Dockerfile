# Single-container production build for Sancho.
# The image defaults to live mode (DEMO_MODE=false below, requiring
# AUTH_JWT_SECRET). The zero-key demo is an explicit opt-in only in
# docker-compose.yml, which sets DEMO_MODE=true for its service and serves
# the full web app + /v1 API on http://localhost:4000 with synthetic data.
FROM node:24-bookworm-slim AS builder

WORKDIR /app

# No native build step: every dependency ships prebuilt binaries (only fsevents,
# macOS-only, has an install script), so the builder needs no toolchain.

# Copy package manifests for all workspaces
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/
COPY packages/governance/package.json ./packages/governance/
COPY packages/cloud-adapters/package.json ./packages/cloud-adapters/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/

# Install workspace dependencies
RUN npm ci

# Copy full source tree
COPY tsconfig.base.json vitest.config.mjs ./
COPY packages/core ./packages/core
COPY packages/governance ./packages/governance
COPY packages/cloud-adapters ./packages/cloud-adapters
COPY apps/api ./apps/api
COPY apps/web ./apps/web
COPY scripts ./scripts
COPY fixtures ./fixtures

# Build workspace packages, the API (to dist) and the web app (to apps/web/dist)
RUN npm run build -w packages/core \
 && npm run build -w packages/governance \
 && npm run build -w packages/cloud-adapters \
 && npm run build -w apps/api \
 && npm run build -w apps/web

# Production web bundle + pruned deps for the sovereign runtime-prod
# target. Merged from the private two-target shape, adapted to the public
# workspace: this builder also builds governance and cloud-adapters,
# which the private builder does not copy but the public runtime needs.
FROM builder AS builder-prod
ENV VITE_DEMO_MODE=false
# X15: pinned receipt public key for the live web bundle (public key only,
# never a secret). Blank = live receipt checks refuse (pinned_key_required).
ARG VITE_RECEIPT_PUBLIC_KEY_PEM=
ENV VITE_RECEIPT_PUBLIC_KEY_PEM=$VITE_RECEIPT_PUBLIC_KEY_PEM
RUN npm run build -w apps/web && npm prune --omit=dev

# Sovereign production runtime (runtime-prod): live mode, fail-closed
# without AUTH_JWT_SECRET, non-root with owned /app/data. Placed BEFORE
# the demo `runtime` stage below so the default (last-stage) build used
# by docker-compose.yml stays the demo image. CASE_STORE defaults to
# sqlite in the image; docker-compose.sovereign.yml overrides it to
# postgres at runtime.
FROM node:24-bookworm-slim AS runtime-prod

WORKDIR /app
ENV NODE_ENV=production
ENV API_PORT=4000
ENV HOST=0.0.0.0
ENV DEMO_MODE=false
ENV CASE_STORE=sqlite
ENV SQLITE_PATH=/app/data/sancho.db

# Security: run as unprivileged user, with an owned data directory.
RUN groupadd -r sancho && useradd -r -g sancho sancho && mkdir -p /app/data && chown sancho:sancho /app/data

# Copy built artifacts and runtime packages (incl. governance and
# cloud-adapters, matching the demo runtime copy set).
COPY --from=builder-prod --chown=sancho:sancho /app/package.json /app/package-lock.json ./
COPY --from=builder-prod --chown=sancho:sancho /app/node_modules ./node_modules
COPY --from=builder-prod --chown=sancho:sancho /app/packages/core ./packages/core
COPY --from=builder-prod --chown=sancho:sancho /app/packages/governance ./packages/governance
COPY --from=builder-prod --chown=sancho:sancho /app/packages/cloud-adapters ./packages/cloud-adapters
COPY --from=builder-prod --chown=sancho:sancho /app/apps/api ./apps/api
COPY --from=builder-prod --chown=sancho:sancho /app/apps/web/dist ./apps/web/dist
COPY --from=builder-prod --chown=sancho:sancho /app/fixtures ./fixtures

USER sancho

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.API_PORT||4000)+'/v1/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

CMD ["node", "apps/api/dist/server.js"]

# Production runtime stage
FROM node:24-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
ENV API_PORT=4000
ENV HOST=0.0.0.0
# Live by default in the image; only docker-compose.yml's demo service overrides this to "true".
ENV DEMO_MODE=false
ENV CASE_STORE=memory

# Security: run as unprivileged user
RUN groupadd -r sancho && useradd -r -g sancho sancho

# Copy built artifacts and runtime packages
COPY --from=builder --chown=sancho:sancho /app/package.json /app/package-lock.json ./
COPY --from=builder --chown=sancho:sancho /app/node_modules ./node_modules
COPY --from=builder --chown=sancho:sancho /app/packages/core ./packages/core
COPY --from=builder --chown=sancho:sancho /app/packages/governance ./packages/governance
COPY --from=builder --chown=sancho:sancho /app/packages/cloud-adapters ./packages/cloud-adapters
COPY --from=builder --chown=sancho:sancho /app/apps/api ./apps/api
COPY --from=builder --chown=sancho:sancho /app/apps/web/dist ./apps/web/dist
COPY --from=builder --chown=sancho:sancho /app/fixtures ./fixtures

USER sancho

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://localhost:4000/v1/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

CMD ["node", "apps/api/dist/server.js"]