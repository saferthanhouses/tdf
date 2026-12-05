// One-time setup: creates the two custom attributes the online menu reads, so they can be edited on
// each item's page in the Square Dashboard. Safe to re-run: an attribute that already exists is left
// as it is. Needs a token with ITEMS_WRITE (the daily pull only needs ITEMS_READ).
//
//   npm run farm:square:setup        (from the repo root, with SQUARE_ACCESS_TOKEN in .env.dev)
import { squareClient } from "./square/client.ts";
import { connectionEnv } from "./square/env.ts";

interface Definition {
  envVar: string;
  data: Record<string, unknown> & { key: string };
}

const visibility = {
  allowed_object_types: ["ITEM", "ITEM_VARIATION"],
  // Editable on the Edit Item page in the Dashboard, and by other apps
  seller_visibility: "SELLER_VISIBILITY_READ_WRITE_VALUES",
  app_visibility: "APP_VISIBILITY_READ_WRITE_VALUES",
};

const definitions: Definition[] = [
  {
    envVar: "SQUARE_ATTR_ORDERABLE_ID",
    data: {
      key: "online_orderable",
      type: "BOOLEAN",
      name: "Available to order online",
      description:
        "Show this on the website's order page. Set it on a variation to override the item's setting.",
      ...visibility,
    },
  },
  {
    envVar: "SQUARE_ATTR_MAXQTY_ID",
    data: {
      key: "max_qty",
      type: "NUMBER",
      number_config: { precision: 0 },
      name: "Max per online order",
      description: "Max per online order. Leave blank for no limit. 0 means it can't be ordered online.",
      ...visibility,
    },
  },
];

const definitionData = (o: unknown) =>
  (o as { custom_attribute_definition_data?: { key?: string } }).custom_attribute_definition_data;

try {
  const env = connectionEnv();
  const square = squareClient({ token: env.SQUARE_ACCESS_TOKEN, environment: env.SQUARE_ENV });
  const existing = (await square.listCatalog(["CUSTOM_ATTRIBUTE_DEFINITION"])) as { id: string }[];

  const ids: string[] = [];
  for (const { envVar, data } of definitions) {
    const found = existing.find((o) => definitionData(o)?.key === data.key);
    if (found) {
      console.log(`${data.key}: already exists (${found.id}), not changed`);
      ids.push(`${envVar}=${found.id}`);
      continue;
    }
    const res = await square.upsertCatalogObject({
      type: "CUSTOM_ATTRIBUTE_DEFINITION",
      id: `#${data.key}`,
      custom_attribute_definition_data: data,
    });
    const id = (res.catalog_object as { id: string }).id;
    console.log(`${data.key}: created (${id})`);
    ids.push(`${envVar}=${id}`);
  }

  console.log(`\nAdd these to the env file (.env.dev locally, the platform env file on the Droplet):\n${ids.join("\n")}`);
} catch (err) {
  console.error(`Setup failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}
