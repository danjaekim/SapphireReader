# Sapphire: builds the web app, then the server that serves it.
# The image it replaces (the one Watchtower would update from) rides along in /app/previous, so the launcher
# can fall back to it when this version won't start. Local builds without registry access can pass
# --build-arg PREVIOUS_IMAGE=node:22-alpine to build with no fallback.
ARG PREVIOUS_IMAGE=ghcr.io/danjaekim/sapphire:latest

FROM ${PREVIOUS_IMAGE} AS previous
# Just that version's own app (not the one it carried), plus which build it was.
RUN mkdir -p /app/dist /app/public /app/node_modules \
 && ( [ -f /app/package.json ] || echo '{"type":"module"}' > /app/package.json ) \
 && node -e 'require("fs").writeFileSync("/app/prev-version.json", JSON.stringify({ version: process.env.APP_VERSION || "", built: process.env.APP_BUILT || "" }))'

FROM node:22-alpine AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-alpine AS server
WORKDIR /server
COPY server/package*.json ./
RUN npm ci
COPY server/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 WEB_DIR=/app/public
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION
ARG APP_BUILT=
ENV APP_BUILT=$APP_BUILT
WORKDIR /app
COPY --from=server /server/node_modules ./node_modules
COPY --from=server /server/dist ./dist
COPY --from=server /server/package.json ./package.json
COPY --from=web /web/dist ./public
COPY server/launch.mjs ./launch.mjs
COPY --from=previous /app/dist ./previous/dist
COPY --from=previous /app/node_modules ./previous/node_modules
COPY --from=previous /app/public ./previous/public
COPY --from=previous /app/package.json ./previous/package.json
COPY --from=previous /app/prev-version.json ./previous/version.json
RUN apk add --no-cache su-exec && mkdir -p /data && chown node:node /data
ENV DATA_DIR=/data
# Starts as root only to fix ownership of the mounted /data folder (and let backups into BACKUP_DIR_2, just the
# folder itself), then drops to node.
RUN printf '#!/bin/sh\nchown -R node:node /data 2>/dev/null\n[ -d "$BACKUP_DIR_2" ] && chown node:node "$BACKUP_DIR_2" 2>/dev/null\nexec su-exec node "$@"\n' > /entrypoint.sh && chmod +x /entrypoint.sh
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/api/health || exit 1
ENTRYPOINT ["/entrypoint.sh"]
# The launcher runs this version, or the previous one (or a rescue page) when it won't start.
CMD ["node", "launch.mjs"]
