# syntax=docker/dockerfile:1.7

FROM node:22-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.25.1 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/domain/package.json packages/domain/
COPY packages/core/package.json packages/core/
COPY packages/adapter-storage-fs/package.json packages/adapter-storage-fs/
COPY packages/adapter-storage-s3/package.json packages/adapter-storage-s3/
COPY packages/adapter-db-sql/package.json packages/adapter-db-sql/
COPY packages/adapter-compiler/package.json packages/adapter-compiler/
COPY packages/adapter-auth/package.json packages/adapter-auth/
COPY packages/sdk/package.json packages/sdk/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp/package.json packages/mcp/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
COPY apps ./apps

RUN pnpm run build

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV WEB_DIST_DIR=/app/apps/web/dist

RUN groupadd --system --gid 1001 nodejs && \
    useradd --system --uid 1001 --gid nodejs openartifacts && \
    mkdir -p /data/blobs /data/db && \
    chown -R openartifacts:nodejs /data

COPY --from=builder --chown=openartifacts:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=openartifacts:nodejs /app/package.json ./package.json
COPY --from=builder --chown=openartifacts:nodejs /app/packages ./packages
COPY --from=builder --chown=openartifacts:nodejs /app/apps/server ./apps/server
COPY --from=builder --chown=openartifacts:nodejs /app/apps/web/dist ./apps/web/dist

USER openartifacts

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/main.js"]
