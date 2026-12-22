FROM cgr.dev/chainguard/wolfi-base:latest@sha256:08fde33c72c0d405d41a7176291e445d12572ce9adc8fe494aa0be6e92f826a5 AS node-runtime

# Use Wolfi's Node build so the app and decoder link the patched system OpenSSL.
RUN apk upgrade --no-cache \
    && apk add --no-cache 'glibc-2.44>=2.44-r34' nodejs-26=26.15.1-r0 \
    && node -e 'const [major, minor, patch] = process.versions.openssl.split(".").map(Number); if (major !== 4 || (minor === 0 && patch < 4) || (minor === 1 && patch < 1)) process.exit(1)'

FROM node-runtime AS build
WORKDIR /workspace
RUN apk add --no-cache npm-12=12.2.3-r2 \
    && npm install --global pnpm@12.26.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN pnpm install --frozen-lockfile
COPY apps apps
COPY packages packages
COPY scripts/docs scripts/docs
COPY docs docs
COPY examples/docker examples/docker
COPY test/smoke/check-browser-notices.mjs test/smoke/
COPY .env.example compose.example.yaml README.md ATTRIBUTION.md SUPPORT.md CONTRIBUTING.md SECURITY.md CODE_OF_CONDUCT.md ./
ARG HEARALONG_DOCS_SOURCE_URL
ARG HEARALONG_DOCS_SOURCE_REVISION
RUN pnpm build && node test/smoke/check-browser-notices.mjs
RUN pnpm --filter @hearalong/server deploy --prod /out/server

FROM node-runtime AS runtime

ARG VERSION=1.2.0-rc.1

RUN apk add --no-cache ffmpeg-9.1=9.1-r1 tini \
    && addgroup -g 1000 node \
    && adduser -S -D -H -u 1000 -G node node \
    && install -d -o node -g node -m 0700 /config /decoder /decoder-work /mnt/Browser_Audio /preparation-state /preparation-control /arr-state /arr-settings /search-requests \
    && install -d -o node -g node -m 2750 /worker-policy \
    && install -d -o node -g node -m 0755 /mnt/Aligned_Audio
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    WEB_ROOT=/app/web
WORKDIR /app/server
COPY --from=build /out/server/package.json ./package.json
COPY --from=build /out/server/node_modules ./node_modules
COPY --from=build /workspace/apps/server/dist ./dist
COPY --from=build /workspace/apps/web/dist /app/web
COPY --from=build /workspace/apps/web/dist/THIRD-PARTY-NOTICES.json /licenses/hearalong/
COPY LICENSE ATTRIBUTION.md /licenses/hearalong/
USER node
EXPOSE 3000
LABEL org.opencontainers.image.title="HearAlong" \
      org.opencontainers.image.description="Synchronized companion audio for shared media playback" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.source="https://github.com/coopa11y/HearAlong" \
      org.opencontainers.image.licenses="GPL-3.0-only"
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || '3000') + '/api/health').then((response) => { if (!response.ok) process.exit(1); }).catch(() => process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/index.js"]
