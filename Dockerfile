FROM node:22-trixie-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-trixie-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
RUN npm ci --omit=dev --workspace=apps/server --include-workspace-root

FROM node:22-trixie-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl fontconfig git libgraphite2-3 pandoc \
    && rm -rf /var/lib/apt/lists/* \
    && curl --proto '=https' --tlsv1.2 -fsSL https://drop-sh.fullyjustified.net | sh \
    && mv tectonic /usr/local/bin/tectonic \
    && chmod +x /usr/local/bin/tectonic \
    && tectonic --version \
    && pandoc --version | head -n 1

WORKDIR /app
COPY --from=builder /app/package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/apps/server/package.json ./apps/server/
COPY --from=builder /app/apps/server/dist ./apps/server/dist
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/templates ./templates

ENV HOST=0.0.0.0
ENV ALLOW_NON_LOOPBACK=1
ENV PORT=4311
ENV WORKSPACE_DIR=/workspace
ENV STATIC_DIR=/app/apps/web/dist
ENV TEMPLATES_DIR=/app/templates

EXPOSE 4311
VOLUME ["/workspace", "/root/.cache/Tectonic"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:4311/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "apps/server/dist/index.js"]
