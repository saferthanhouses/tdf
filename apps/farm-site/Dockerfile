# Farm website: static Astro build served by Caddy. Public, behind the platform's edge Caddy.
# Build from this directory: docker build apps/farm-site
#
# The online menu (src/data/menu.json, pulled from Square) comes from the "menu" build context: on the
# Droplet, the last good pull in $STATE_DIR/farm-menu (see infra/platform/farm-menu-rebuild.sh).
# Without one, /order says the menu isn't available. To build with a menu by hand:
#   docker build --build-context menu=<directory containing menu.json> apps/farm-site

# Default for the "menu" context: empty. A --build-context named menu replaces this stage.
FROM scratch AS menu

FROM node:24-slim AS deps
WORKDIR /site
COPY package.json package-lock.json ./
RUN npm ci
COPY . .

# Pulls the menu from Square: the farm-menu-pull service in infra/platform/compose.yaml.
FROM deps AS menu-pull
CMD ["node_modules/.bin/tsx", "scripts/pull-menu.ts"]

FROM deps AS build
COPY --from=menu . /menu/
RUN if [ -f /menu/menu.json ]; then cp /menu/menu.json src/data/menu.json; fi \
	&& npm run build

FROM caddy:2-alpine
COPY --from=build /site/dist /srv
CMD ["caddy", "file-server", "--root", "/srv", "--listen", ":80"]
