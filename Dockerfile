FROM oven/bun:1.3.8 AS site
WORKDIR /app
COPY package.json bun.lock ./
COPY api/package.json api/
COPY frontend/package.json frontend/
RUN bun install --frozen-lockfile
COPY frontend frontend
RUN bun run build

FROM oven/bun:1.3.8-slim
WORKDIR /app
COPY package.json bun.lock ./
COPY api/package.json api/
COPY frontend/package.json frontend/
RUN bun install --frozen-lockfile --production --filter ai-researcher-api
COPY api/src api/src
COPY api/drizzle api/drizzle
COPY --from=site /app/frontend/dist site

ENV API_HOST=0.0.0.0 API_SITE_DIR=/app/site
USER bun
EXPOSE 8001
HEALTHCHECK --interval=5s --timeout=5s --retries=12 \
  CMD ["bun", "-e", "process.exit((await fetch('http://127.0.0.1:' + (process.env.API_PORT || 8001) + '/api/libraries')).ok ? 0 : 1)"]
CMD ["bun", "api/src/index.ts"]
