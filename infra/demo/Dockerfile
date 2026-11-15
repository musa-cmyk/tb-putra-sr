# Online client demo image (DEMO-ONLINE-1). Builds only what the demo launcher runs.
FROM node:24.20.0-bookworm-slim AS build
WORKDIR /workspace
ENV NEXT_TELEMETRY_DISABLED=1
RUN corepack enable && corepack prepare pnpm@11.19.0 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build \
  --filter=@tbpsr/database --filter=@tbpsr/bootstrap-tenant --filter=@tbpsr/bootstrap-operations \
  --filter=@tbpsr/api --filter=@tbpsr/worker --filter=@tbpsr/operations-web

FROM node:24.20.0-bookworm-slim
WORKDIR /workspace
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /workspace /workspace
USER node
CMD ["bash", "infra/demo/render-start.sh"]
