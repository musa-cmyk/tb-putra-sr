FROM node:24.20.0-bookworm-slim AS build
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@11.19.0 --activate
COPY . .
RUN pnpm install --frozen-lockfile
ARG TARGET
RUN pnpm turbo run build --filter="${TARGET}"

FROM node:24.20.0-bookworm-slim AS runtime
WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@11.19.0 --activate
COPY --from=build /workspace /workspace
ARG START_COMMAND
ENV START_COMMAND=${START_COMMAND}
CMD ["sh", "-c", "$START_COMMAND"]
