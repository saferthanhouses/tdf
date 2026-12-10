# Farm website: Astro, served by its Node server (@astrojs/node, standalone). Every page is built to
# static HTML except /order, which is rendered per request from farm-api (FARM_API_URL). Public,
# behind the platform's edge Caddy.
# Build from this directory: docker build apps/farm-site
FROM node:24-slim AS build
WORKDIR /site
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Umami's website ID for the analytics tracker (compose.yaml passes it in); empty: no tracker
ARG PUBLIC_UMAMI_WEBSITE_ID=""
RUN npm run build

# Runtime dependencies only (astro and the Node adapter), for the server bundle
FROM node:24-slim AS deps
WORKDIR /site
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-slim
WORKDIR /site
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4321
COPY --from=deps /site/node_modules ./node_modules
COPY --from=build /site/dist ./dist
COPY package.json ./
USER node
EXPOSE 4321
CMD ["node", "dist/server/entry.mjs"]
