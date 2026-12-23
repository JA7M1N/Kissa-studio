# Worker image: Node 22 + ffmpeg (libass) + Noto fonts for every Indic script we ship.
# Chromium (Playwright) prints PDF exports; ffmpeg is used from Phase C (subtitles/dubbing).
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-noto-core fonts-noto-extra fonts-noto-ui-core ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
# Headless Chromium + its system libraries for HTML-to-PDF exports.
RUN pnpm exec playwright install --with-deps chromium
COPY . .
ENV NODE_ENV=production
# /healthz on HEALTH_PORT (worker/health-server.ts). WORKER_GROUP picks jobs or media.
ENV HEALTH_PORT=8080
EXPOSE 8080
# pg-boss stops gracefully on SIGTERM (20 s); give the platform a little longer.
STOPSIGNAL SIGTERM
CMD ["pnpm", "worker:start"]
