# Install and build run on the build machine's own platform ($BUILDPLATFORM):
# the output is JavaScript, the same for every target, and emulating arm64 on
# an x86 builder (or the reverse) is several times slower. The
# standalone output has no native modules; only the runtime stages below are
# the target platform.
FROM --platform=$BUILDPLATFORM oven/bun:1.4.1 AS builder
WORKDIR /app

COPY package.json bun.lock ./
COPY apps/web/package.json ./apps/web/package.json
COPY packages/api-contract/package.json ./packages/api-contract/package.json
COPY packages/test-utils/package.json ./packages/test-utils/package.json
COPY packages/email-editor/package.json ./packages/email-editor/package.json
COPY packages/email-blocks/package.json ./packages/email-blocks/package.json

RUN bun install --frozen-lockfile --ignore-scripts --filter @sendlit/web --filter @sendlit/email-editor --filter @sendlit/email-blocks

COPY packages/api-contract ./packages/api-contract
COPY packages/test-utils ./packages/test-utils
COPY packages/email-editor ./packages/email-editor
COPY packages/email-blocks ./packages/email-blocks
COPY apps/web ./apps/web

ENV NEXT_TELEMETRY_DISABLED=1

RUN bun --filter @sendlit/email-editor build \
    && bun --filter @sendlit/email-blocks build \
    && bun --filter @sendlit/web build

# The runtime's operating system: only the Alpine packages Bun needs, plus a
# shell and CA certificates. Keep this stage and the first COPYs of the runner
# identical in apps/api/Dockerfile and apps/web/Dockerfile: the two images then
# share those layers, so a host running both pulls and stores them once.
FROM oven/bun:1.4.1-alpine AS rootfs
RUN apk add --no-cache --initdb --root /rootfs \
        --keys-dir /etc/apk/keys --repositories-file /etc/apk/repositories \
        alpine-baselayout alpine-release busybox-binsh ca-certificates-bundle libstdc++ \
    && echo 'bun:x:1000:1000::/home/bun:/bin/sh' >> /rootfs/etc/passwd \
    && echo 'bun:x:1000:' >> /rootfs/etc/group \
    && install -d -o 1000 -g 1000 /rootfs/home/bun

FROM scratch AS runner
COPY --from=rootfs /rootfs /
COPY --from=rootfs /usr/local /usr/local
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bun-node-fallback-bin
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
ENV NODE_ENV=production
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

COPY --from=builder --chown=bun:bun /app/apps/web/.next/standalone ./
COPY --from=builder --chown=bun:bun /app/apps/web/.next/static ./apps/web/.next/static

USER bun

EXPOSE 3000

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["bun", "apps/web/server.js"]
