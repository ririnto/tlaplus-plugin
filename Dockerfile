FROM node:24-bookworm-slim AS build
COPY --from=oven/bun:1.5.0 /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts \
    && bun run pack:client mcp --pack-destination /tmp \
    && npm install --prefix /server --ignore-scripts --no-audit --no-fund /tmp/*.tgz

FROM node:24-bookworm-slim
COPY --from=build /server/node_modules /server/node_modules
USER node
WORKDIR /project
CMD ["/server/node_modules/.bin/tlaplus-mcp"]
