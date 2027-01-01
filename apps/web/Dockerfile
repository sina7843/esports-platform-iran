# syntax=docker/dockerfile:1.7
FROM node:24-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@11.5.2 --activate
# Slow or unstable links to the registry: one package store for the three images that survives a failed build, longer
# timeouts and fewer parallel downloads. CI checks the same lockfile against the supply-chain policies, so the image
# build does not ask the registry about every package again; package hashes are still verified.
ENV pnpm_config_store_dir=/pnpm/store pnpm_config_trust_lockfile=true pnpm_config_fetch_timeout=300000 \
    pnpm_config_fetch_retries=5 pnpm_config_network_concurrency=8
WORKDIR /app

FROM base AS build
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/ui/package.json packages/ui/
COPY apps/web/package.json apps/web/
# vite needs a native binding that is an optional package: when its download fails, pnpm skips it and still exits 0.
# Loading vite here retries an incomplete install, and fails this step rather than leaving it in the build cache.
RUN --mount=type=cache,id=esp-pnpm-store,target=/pnpm/store,sharing=locked \
    for attempt in 1 2 3; do \
      pnpm install --frozen-lockfile --filter @esp/web... \
        && (cd apps/web && node -e "import('vite')") && exit 0; \
    done; exit 1
COPY packages/contracts packages/contracts
COPY packages/ui packages/ui
COPY apps/web apps/web
# The dev sign-in block ships only when the deployment enables dev login (private trial); never in a real production build.
ARG VITE_DEV_LOGIN=false
ENV VITE_DEV_LOGIN=$VITE_DEV_LOGIN
RUN pnpm --filter @esp/contracts build && pnpm --filter @esp/web build

# Unprivileged nginx serving the static bundle; /api is proxied to the api service on the internal network.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null 2>&1 || exit 1
