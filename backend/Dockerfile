FROM node:20-alpine AS builder

WORKDIR /app

# Build dependencies for native modules (bcrypt)
RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

# Production stage
FROM node:20-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
# Pruned production dependencies, including the natively built bcrypt binding
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
# Versioned SQL migrations and demo seed, applied by "node dist/db/migrate.js"
COPY --from=builder /app/db ./db

# Writable directory for filesystem WORM audit archives (named volume in compose)
RUN mkdir -p /app/data/worm-archives && chown -R node:node /app/data
ENV WORM_ARCHIVE_DIR=/app/data/worm-archives

USER node
EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:4000/api/health/live || exit 1

CMD ["node", "dist/main"]
