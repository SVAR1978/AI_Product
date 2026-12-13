FROM node:22-bookworm-slim AS node-base
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates openssl \
    && rm -rf /var/lib/apt/lists/*

FROM node-base AS build
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/sandbox/package.json apps/sandbox/
COPY apps/web/package.json apps/web/
COPY packages/ai/package.json packages/ai/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
RUN npm ci
COPY . .
RUN npm run build

FROM build AS migrate
USER node
CMD ["npm", "run", "db:migrate"]

FROM build AS runtime-tree
RUN npm prune --omit=dev --ignore-scripts

FROM node-base AS runtime
ENV NODE_ENV=production
COPY --from=runtime-tree /workspace/package.json ./
COPY --from=runtime-tree /workspace/node_modules ./node_modules
COPY --from=runtime-tree /workspace/packages/ai/package.json ./packages/ai/
COPY --from=runtime-tree /workspace/packages/ai/dist ./packages/ai/dist
COPY --from=runtime-tree /workspace/packages/contracts/package.json ./packages/contracts/
COPY --from=runtime-tree /workspace/packages/contracts/dist ./packages/contracts/dist
COPY --from=runtime-tree /workspace/packages/database/package.json ./packages/database/
COPY --from=runtime-tree /workspace/packages/database/dist ./packages/database/dist
COPY --from=runtime-tree /workspace/apps/api/dist ./apps/api/dist
COPY --from=runtime-tree /workspace/apps/sandbox/dist ./apps/sandbox/dist
COPY apps/sandbox/engine ./apps/sandbox/engine
COPY apps/sandbox/public ./apps/sandbox/public
COPY apps/sandbox/sql ./apps/sandbox/sql
COPY scripts/deploy/provision-admin.mjs ./scripts/deploy/
USER node

FROM runtime AS api
CMD ["node", "apps/api/dist/server.js"]

FROM runtime AS sandbox
CMD ["node", "apps/sandbox/dist/server.js"]

FROM docker:29-cli AS docker-cli
FROM runtime AS worker
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
CMD ["node", "apps/api/dist/worker.js"]

FROM nginx:alpine AS web
COPY scripts/deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
