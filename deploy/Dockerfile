FROM node:22.23.5-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit
COPY . .
RUN npm run build

FROM node:22.23.5-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 MC_DATA_DIR=/data MC_PREVIEW_SESSION=0
COPY --from=build /app/.output ./.output
COPY --from=build --chmod=644 /app/scripts/mc-maintenance.mjs ./scripts/mc-maintenance.mjs
COPY --chmod=755 deploy/entrypoint.sh /entrypoint.sh
RUN install -d -m 700 -o node -g node /data && touch /data/.initialized && chown node:node /data/.initialized
USER node
EXPOSE 8080
ENTRYPOINT ["/entrypoint.sh"]
