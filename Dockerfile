# syntax=docker/dockerfile:1
#
# One Dockerfile, four runtime targets: `api`, `worker`, `web`, `site`.
#
# The worker is the heavy one — it carries FFmpeg and Chromium so nobody has to
# install media tooling by hand. The API needs FFmpeg only to probe uploads, and
# the web and site targets are static bundles behind nginx, so none of them pay
# for Chromium.

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NODE_ENV=production
# The slim image ships no libssl. Without it Prisma cannot detect the OpenSSL
# version while installing and generating, silently falls back to engines for
# openssl-1.1.x, and then at runtime -- where the api and worker stages have
# installed openssl -- finds it needs openssl-3.0.x and stops to download them.
# Having it here bakes the right engines in, so a container starts without
# reaching for the network and works on a host that has no route to it.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Everything from here installs and runs as `node`, the user the runtime stages
# drop to anyway. A tree installed by root is one the app cannot write to, and
# it does need to write: Remotion puts its webpack cache inside
# packages/remotion/node_modules, so a root-owned tree makes every render a full
# rebuild. Owning it from the start is free, where a `chown -R` in the runtime
# stages would copy 800MB of node_modules into another layer.
RUN corepack enable && mkdir -p /pnpm /app && chown node:node /pnpm /app
WORKDIR /app
USER node


# --- Dependencies ------------------------------------------------------------
# Manifests are copied on their own so a source-only change reuses this layer.
FROM base AS deps
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/api/package.json ./apps/api/
COPY --chown=node:node apps/cli/package.json ./apps/cli/
COPY --chown=node:node apps/renderer/package.json ./apps/renderer/
COPY --chown=node:node apps/site/package.json ./apps/site/
COPY --chown=node:node apps/web/package.json ./apps/web/
COPY --chown=node:node apps/worker/package.json ./apps/worker/
COPY --chown=node:node packages/core/package.json ./packages/core/
COPY --chown=node:node packages/database/package.json ./packages/database/
COPY --chown=node:node packages/media/package.json ./packages/media/
COPY --chown=node:node packages/providers/package.json ./packages/providers/
COPY --chown=node:node packages/remotion/package.json ./packages/remotion/
COPY --chown=node:node packages/timeline/package.json ./packages/timeline/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store,uid=1000,gid=1000 \
    pnpm install --frozen-lockfile --prod=false


# --- Source ------------------------------------------------------------------
FROM deps AS source
COPY --chown=node:node tsconfig.base.json vitest.config.ts ./
COPY --chown=node:node prisma ./prisma
COPY --chown=node:node packages ./packages
COPY --chown=node:node apps ./apps
# The Prisma client is generated, not committed, so it has to be built here.
RUN pnpm exec prisma generate


# --- Web ---------------------------------------------------------------------
FROM source AS web-build
RUN pnpm --filter @veyso/web build

# The unprivileged variant, not stock nginx: it runs the master process as a
# non-root user with its cache and pid paths already owned correctly, and
# listens on 8080. Adding `USER nginx` to the stock image instead leaves the
# master unable to create /var/cache/nginx and it exits at startup.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS web
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
# A template rather than a finished config: the image's own entrypoint expands
# it at startup, so the same bytes proxy to a Compose container called `api` or
# to a Fly app over .flycast depending only on the environment. The filter keeps
# envsubst away from nginx's own $host and $request_uri, which are not ours to
# substitute.
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
ENV NGINX_ENVSUBST_FILTER="^VEYSO_" \
    VEYSO_RESOLVER="127.0.0.11 valid=10s ipv6=off" \
    VEYSO_API_UPSTREAM="http://api:3000" \
    VEYSO_POSTHOG_KEY="" \
    VEYSO_POSTHOG_HOST=""
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 \
    CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]



# --- Marketing site ----------------------------------------------------------
# Same shape as the web target: build with the workspace, serve the static
# output from the unprivileged nginx image on 8080 — which is also the port
# Fly expects as `internal_port`.
FROM source AS site-build
# The prerender script. Copied here rather than into `source`, so a change to
# any other script does not invalidate the cached layers the api, worker and
# web stages are built from — and so the dependency is visible: this stage is
# the only one that runs anything out of scripts/.
COPY --chown=node:node scripts/prerender-site.mjs ./scripts/prerender-site.mjs

# Chromium, for the prerender pass below. Installed here rather than in `base`
# so the three runtime stages that have no use for a browser do not carry one;
# this stage is discarded once its `dist` has been copied out, so none of it
# reaches the image that ships.
#
# `--with-deps` needs apt, so the install runs as root — which without
# PLAYWRIGHT_BROWSERS_PATH would put the browser in /root/.cache, where the
# `node` user that runs the build cannot see it. The shared path is read by
# Playwright at install *and* at launch, so setting it once answers both.
#
# The workspace's own binary, never `npx playwright@<version>`. A pinned
# version downloads that release's browser revisions while the library in
# node_modules looks for its own, and the two disagree the moment the range in
# package.json resolves to anything newer — which it had: `^1.49.0` was
# installed as 1.62.1, so a pinned 1.49.0 install left the build asking for a
# `chrome-headless-shell` that had never been downloaded. Using the binary that
# ships with the resolved version makes the revisions match by construction,
# and keeps matching when the dependency is bumped.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
USER root
RUN node_modules/.bin/playwright install --with-deps chromium \
    && chmod -R a+rX /ms-playwright
USER node

# Build, then run the page once and keep what it produced.
#
# Without the second step the site ships as an empty `<div id="root">` — which
# is what it did until 2026-09-25, and why no answer engine could cite it. The
# prerender step fails the build if a route renders under 200 characters of
# text, so a bundle that stops mounting breaks here rather than deploying as a
# blank page that still looks like a page.
RUN pnpm --filter @veyso/site build && node scripts/prerender-site.mjs

FROM nginxinc/nginx-unprivileged:1.27-alpine AS site
COPY --from=site-build /app/apps/site/dist /usr/share/nginx/html
# A template rather than a finished config, like the portal's: the image's own
# entrypoint expands it at startup so the same bytes point at whichever app the
# deployment names. The default is the portal on this machine, because a site
# whose buttons go nowhere is worse than one whose buttons go somewhere plausible.
COPY docker/nginx.site.conf /etc/nginx/templates/default.conf.template
ENV NGINX_ENVSUBST_FILTER="^VEYSO_" \
    VEYSO_APP_URL="http://localhost:8080" \
    VEYSO_INTEREST_ENDPOINT="" \
    VEYSO_POSTHOG_KEY="" \
    VEYSO_POSTHOG_HOST=""
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --retries=5 \
    CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]

# --- API ---------------------------------------------------------------------
FROM source AS api
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/storage /app/work \
    && chown -R node:node /app/storage /app/work
ENV PORT=3000 \
    HOST=0.0.0.0 \
    LOCAL_STORAGE_PATH=/app/storage \
    WORK_DIR=/app/work
EXPOSE 3000
USER node
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "exec", "tsx", "apps/api/src/index.ts"]


# --- Worker ------------------------------------------------------------------
FROM source AS worker
USER root
# FFmpeg for media processing, Chromium for Remotion. Bundling them is the whole
# point of the container: `docker compose up` must work with nothing installed
# on the host.
# Noto CJK and core: every language a film is translated into. A page's own
# fonts draw Latin; Chromium falls back to these for Japanese, Korean, Thai,
# Arabic, Devanagari, Tamil and Telugu rather than drawing boxes.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ffmpeg \
        chromium \
        ca-certificates \
        openssl \
        fonts-liberation \
        fonts-dejavu-core \
        fonts-noto-color-emoji \
        fonts-noto-cjk \
        fonts-noto-core \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/storage /app/work \
    && chown -R node:node /app/storage /app/work
ENV LOCAL_STORAGE_PATH=/app/storage \
    WORK_DIR=/app/work \
    REMOTION_BROWSER_EXECUTABLE=/usr/bin/chromium \
    REMOTION_GL=swangle
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD pgrep -f "apps/worker/src/index.ts" > /dev/null || exit 1
CMD ["pnpm", "exec", "tsx", "apps/worker/src/index.ts"]

