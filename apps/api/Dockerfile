# syntax=docker/dockerfile:1.7
# Bharat UCO Exchange API and worker image (one image, two commands). Build from the repository root:
#   docker build -f apps/api/Dockerfile -t bharat-uco-api:<git-sha> .
# Runs as the unprivileged `node` user. Configuration only through environment variables injected by the host's secret manager
# (docs/deployment/environment.md); nothing secret is baked in. APP_ENV=production is refused by the application until G2.
#   API:        (default CMD)                             node apps/api/dist/main.js
#   Worker:     docker run … bharat-uco-api node apps/api/dist/worker.js
#   Migrations: docker run … bharat-uco-api pnpm --filter @ucoex/database migrate:deploy   (owner role, one-off, before the release)
#   Queues:     docker run … bharat-uco-api node database/scripts/install-pgboss.js         (owner role, one-off)

ARG NODE_IMAGE=node:22.23.5-bookworm-slim

FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@11.9.0 --no-fund --no-audit
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@ucoex/api..." --filter "@ucoex/database" \
  && pnpm --filter @ucoex/shared build \
  && pnpm --filter @ucoex/database generate \
  && pnpm --filter @ucoex/api build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini && rm -rf /var/lib/apt/lists/* \
  && npm install -g pnpm@11.9.0 --no-fund --no-audit
WORKDIR /repo
COPY --from=build --chown=node:node /repo /repo
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||4000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/api/dist/main.js"]
