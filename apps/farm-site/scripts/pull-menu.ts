// npm run menu:pull — writes src/data/menu.json from the Square catalog. Exits non-zero, leaving
// the existing menu.json untouched, if anything fails.
// MENU_FILE overrides where it goes: on the Droplet, the last-good copy in $STATE_DIR/farm-menu.
import { MENU_FILE } from "../src/lib/menu.ts";
import { pullMenu } from "./menu/pull.ts";
import { squareClient } from "./square/client.ts";
import { menuEnv } from "./square/env.ts";

const outFile = process.env.MENU_FILE || MENU_FILE;

try {
  const env = menuEnv();
  const square = squareClient({ token: env.SQUARE_ACCESS_TOKEN, environment: env.SQUARE_ENV });
  const menu = await pullMenu({
    listCatalog: square.listCatalog,
    outFile,
    locationId: env.SQUARE_LOCATION_ID,
    orderableAttributeId: env.SQUARE_ATTR_ORDERABLE_ID,
    maxQtyAttributeId: env.SQUARE_ATTR_MAXQTY_ID,
  });
  const variations = menu.items.reduce((n, i) => n + i.variations.length, 0);
  console.log(`Menu pulled: ${menu.items.length} items, ${variations} variations -> ${outFile}`);
} catch (err) {
  console.error(`Menu pull failed; ${outFile} was not changed.\n${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
