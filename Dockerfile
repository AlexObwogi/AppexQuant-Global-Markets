# Multi-stage production build for QUANTIS persistent API & worker server
FROM node:22-bookworm-slim AS builder

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# Prune devDependencies after building server-dist/server.cjs and dist/
RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 1001 quantis \
  && useradd --system --uid 1001 --gid quantis quantis

COPY --from=builder --chown=quantis:quantis /app/node_modules ./node_modules
COPY --from=builder --chown=quantis:quantis /app/server-dist ./server-dist
COPY --from=builder --chown=quantis:quantis /app/dist ./dist
COPY --from=builder --chown=quantis:quantis /app/src/lib/db ./src/lib/db
COPY --from=builder --chown=quantis:quantis /app/package.json ./package.json

USER quantis

EXPOSE 3000

CMD ["node", "server-dist/server.cjs"]
