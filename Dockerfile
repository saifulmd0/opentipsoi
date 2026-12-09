# OpenTipsoi server + web interface.
# Builds for amd64, arm64 and arm/v7, which covers every MikroTik that runs containers:
#   docker buildx build --platform linux/arm64 -t opentipsoi .
# The server is bundled into a single JavaScript file, so it is built once on the
# build machine's own architecture and copied into each target image.

FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm run build -w @opentipsoi/web && npm run build -w @opentipsoi/server \
 && node -e 'const v=require("./package.json").version; process.stdout.write(JSON.stringify({version:v})+"\n")' > release.json

# Runtime: plain Alpine plus only the Node binary (no npm, yarn or corepack), and pg_dump
# for the backups taken before every update. Keep the Alpine version in step with the one
# node:22-alpine is built on. Changing this stage (or the Node version) means raising
# "minImageVersion" in package.json, so older images are told to update the image itself.
FROM node:22-alpine AS node
FROM alpine:3.24
RUN apk add --no-cache libstdc++ libgcc postgresql17-client \
 && addgroup -S app && adduser -S -G app -h /app app \
 && mkdir -p /data && chown app:app /data
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
# Keep the JavaScript heap small so the container fits on routers with little RAM.
ENV NODE_ENV=production NODE_OPTIONS="--max-old-space-size=128 --max-semi-space-size=2" DEVICE_PORT=8088 API_PORT=3000 API_HOST=0.0.0.0 \
    OPENTIPSOI_BUILTIN=/app/release OPENTIPSOI_DATA=/data
# The version built into the image. Updates installed from the web interface go into /data
# and are started by the launcher instead, when they are newer.
COPY --from=build /app/release.json release/release.json
COPY --from=build /app/apps/server/dist release/apps/server/dist
COPY --from=build /app/apps/server/drizzle release/apps/server/drizzle
COPY --from=build /app/apps/web/dist release/apps/web/dist
COPY --from=build /app/apps/server/dist/launcher.mjs launcher.mjs
# Downloaded versions and database backups. Keep it on a volume (or a router disk folder).
VOLUME /data
EXPOSE 8088 3000
# The launcher starts as root only to hand /data to the "app" user; the server itself runs as "app".
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/health >/dev/null || exit 1
CMD ["node", "/app/launcher.mjs"]
