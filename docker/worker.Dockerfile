# Worker image: Node 22 + ffmpeg (libass) + Noto fonts for every Indic script we ship.
# Used from Phase C (subtitles/dubbing); the Phase A worker only needs Node.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg fonts-noto-core fonts-noto-extra fonts-noto-ui-core ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV NODE_ENV=production
CMD ["pnpm", "worker:start"]
