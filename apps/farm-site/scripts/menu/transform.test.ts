import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildMenu } from "./transform.ts";

const catalog = JSON.parse(readFileSync(new URL("./fixtures/catalog.json", import.meta.url), "utf8")).objects;
const config = { locationId: "LOC1", orderableAttributeId: "ORDERABLE_DEF", maxQtyAttributeId: "MAXQTY_DEF" };
const now = new Date("2026-12-05T06:00:00Z");
const menu = buildMenu(catalog, config, now);
const item = (id: string) => menu.items.find((i) => i.id === id);
const variationIds = (id: string) => item(id)?.variations.map((v) => v.id);

test("only orderable items, sorted by name", () => {
  assert.deepEqual(
    menu.items.map((i) => i.name),
    ["Bone Broth", "Chicken Pot Pie", "Grass-fed Lamb"],
  );
  assert.equal(menu.generatedAt, "2026-12-05T06:00:00.000Z");
  assert.equal(menu.locationId, "LOC1");
});

test("a variation's max_qty overrides the item's; variations sorted by ordinal", () => {
  assert.deepEqual(item("POTPIE")?.variations, [
    { id: "POTPIE_INDIVIDUAL", name: "Individual", priceCents: 1200, currency: "USD", maxQty: 10 },
    { id: "POTPIE_FAMILY", name: "Family", priceCents: 3600, currency: "USD", maxQty: 4 },
  ]);
});

test("an item-level flag alone makes its variations orderable", () => {
  assert.deepEqual(variationIds("POTPIE"), ["POTPIE_INDIVIDUAL", "POTPIE_FAMILY"]);
});

test("a variation-level flag works without the item's, and unset means not orderable", () => {
  assert.deepEqual(variationIds("BROTH"), ["BROTH_QUART"]);
});

test("a variation can opt out of an orderable item", () => {
  assert.ok(!variationIds("LAMB")?.includes("LAMB_GROUND"));
});

test("values are matched by definition ID, even when the map key has an app prefix", () => {
  assert.deepEqual(variationIds("LAMB"), ["LAMB_CHOPS"]);
});

test("blank max_qty means no limit", () => {
  assert.equal(item("LAMB")?.variations[0]?.maxQty, null);
});

test("max_qty of 0 or negative means not orderable", () => {
  assert.equal(item("EGGS"), undefined);
});

test("an archived item is skipped", () => {
  assert.equal(item("QUICHE_ARCHIVED"), undefined);
});

test("items and variations not at the location are skipped", () => {
  assert.equal(item("DUCK_ELSEWHERE"), undefined); // only present at LOC2
  assert.ok(!variationIds("LAMB")?.includes("LAMB_SHANKS")); // absent at LOC1
});

test("no price (missing or variable, including a location override to variable) is skipped", () => {
  assert.equal(item("HANDPIE_NO_PRICE"), undefined);
  assert.ok(!variationIds("LAMB")?.includes("LAMB_WHOLE"));
  assert.ok(!variationIds("LAMB")?.includes("LAMB_HALF"));
});

test("a location's price override is used", () => {
  assert.equal(item("LAMB")?.variations[0]?.priceCents, 2200);
});

test("image IDs resolve to URLs; unknown IDs are dropped", () => {
  assert.deepEqual(item("POTPIE")?.imageUrls, ["https://items-images.example/potpie.jpg"]);
  assert.deepEqual(item("LAMB")?.imageUrls, []);
});

test("descriptions: plain text trimmed, deprecated field as fallback, none is null", () => {
  assert.equal(item("POTPIE")?.description, "Our own birds, in a butter crust.");
  assert.equal(item("BROTH")?.description, "Old description field only");
  assert.equal(item("LAMB")?.description, null);
});

test("an empty catalog gives a valid, empty menu", () => {
  assert.deepEqual(buildMenu([], config, now).items, []);
});

test("an ITEM with an unexpected shape fails instead of being skipped", () => {
  const broken = { type: "ITEM", id: "X", item_data: { name: 42 } };
  assert.throws(() => buildMenu([broken], config, now));
});
