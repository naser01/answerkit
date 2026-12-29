# The portal as one service. Build it from the repository's own folder, since
# it holds the core beside the app; `docker compose build` here does that.
#
#   docker build -f apps/web/Dockerfile -t answerkit-web .
#
# The build arguments are baked into the pages. None is a secret: keys are
# given only when the container runs, never here.
FROM node:22-bookworm-slim AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN npm ci --no-audit --no-fund && npm run build
WORKDIR /src/apps/web
RUN npm ci --no-audit --no-fund
ARG SITE_URL
ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_INSTANCE_NAME
ARG NEXT_PUBLIC_SUPPORT_EMAIL
ARG NEXT_PUBLIC_INSTANCE_LOGO
RUN npm run build && npm prune --omit=dev --no-audit --no-fund && rm -rf .next/cache

FROM node:22-bookworm-slim
# git: a draft sent to a repository is committed and pushed from a temporary clone.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 NPM_CONFIG_UPDATE_NOTIFIER=false PORT=3000 WORKSPACES_DIR=/data/workspaces
COPY --from=build --chown=node:node /src/apps/web ./
# Every brand's workspace. Keep it on a disk that lasts: a volume.
RUN mkdir -p /data/workspaces && chown -R node:node /data
VOLUME /data
USER node
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start"]
