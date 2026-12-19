FROM oven/bun:1 AS build
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile && bun run build && bun run build:extension

# Exported with `docker build --target extension --output ...`, to load as an unpacked extension.
FROM scratch AS extension
COPY --from=build /src/apps/extension/dist /

FROM oven/bun:1-slim
WORKDIR /app
COPY --from=build /src/dist/server ./dist/server
COPY --from=build /src/dist/web ./dist/web
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATABASE_PATH=/data/history.db WEB_DIST=/app/dist/web
RUN mkdir /data && chown bun:bun /data
VOLUME /data
USER bun
EXPOSE 8787
CMD ["bun", "dist/server/index.js"]
