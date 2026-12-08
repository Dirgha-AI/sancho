# Single-container production build for the Sancho demo appliance.
# `docker compose up` builds this image and serves the full web app + /v1 API
# on http://localhost:4000 using synthetic demo data only (no keys required).
FROM node:24-bookworm-slim AS builder

WORKDIR /app

# No native build step: every dependency ships prebuilt binaries (only fsevents,
# macOS-only, has an install script), so the builder needs no toolchain.

# Copy package manifests for all workspaces
COPY package.json package-lock.json .npmrc ./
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

# Production runtime stage
FROM node:24-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
ENV API_PORT=4000
ENV HOST=0.0.0.0
ENV DEMO_MODE=true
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