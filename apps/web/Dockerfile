# syntax=docker/dockerfile:1.7
# Bharat UCO Exchange web image (Next.js). Build from the repository root:
#   docker build -f apps/web/Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.<staging-domain> \
#     --build-arg NEXT_PUBLIC_TURNSTILE_SITE_KEY=<public site key, optional> -t bharat-uco-web:<git-sha> .
# NEXT_PUBLIC_* values are public by design (they are compiled into the browser bundle); never pass a secret as a build argument.
# The API origin is also written into the Content-Security-Policy connect-src (next.config.mjs).

ARG NODE_IMAGE=node:22.23.5-bookworm-slim

FROM ${NODE_IMAGE} AS build
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY=""
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1 \
  NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} NEXT_PUBLIC_TURNSTILE_SITE_KEY=${NEXT_PUBLIC_TURNSTILE_SITE_KEY}
RUN test -n "$NEXT_PUBLIC_API_URL" || (echo "NEXT_PUBLIC_API_URL build argument is required" && exit 1) && npm install -g pnpm@11.9.0 --no-fund --no-audit
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@ucoex/web..." \
  && pnpm --filter @ucoex/web build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@11.9.0 --no-fund --no-audit
WORKDIR /repo
COPY --from=build --chown=node:node /repo /repo
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["pnpm", "--filter", "@ucoex/web", "start"]
