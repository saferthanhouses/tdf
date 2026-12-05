import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pullMenu } from "./pull.ts";

const catalog = JSON.parse(readFileSync(new URL("./fixtures/catalog.json", import.meta.url), "utf8")).objects;
const config = { locationId: "LOC1", orderableAttributeId: "ORDERABLE_DEF", maxQtyAttributeId: "MAXQTY_DEF" };
const LAST_GOOD = '{"the":"last good menu"}\n';

async function withExistingMenu() {
  const dir = await mkdtemp(path.join(tmpdir(), "menu-test-"));
  const outFile = path.join(dir, "menu.json");
  await writeFile(outFile, LAST_GOOD);
  return { dir, outFile };
}

test("a successful pull replaces menu.json and leaves no temp file", async () => {
  const { dir, outFile } = await withExistingMenu();
  const menu = await pullMenu({ ...config, outFile, listCatalog: async () => catalog });
  assert.equal(menu.items.length, 3);
  assert.deepEqual(JSON.parse(await readFile(outFile, "utf8")), menu);
  assert.deepEqual(await readdir(dir), ["menu.json"]);
});

test("a failed Square request leaves the existing menu.json untouched", async () => {
  const { dir, outFile } = await withExistingMenu();
  const listCatalog = async () => {
    throw new Error("GET /v2/catalog/list: HTTP 401 (UNAUTHORIZED)");
  };
  await assert.rejects(pullMenu({ ...config, outFile, listCatalog }), /401/);
  assert.equal(await readFile(outFile, "utf8"), LAST_GOOD);
  assert.deepEqual(await readdir(dir), ["menu.json"]);
});

test("a response that won't parse leaves the existing menu.json untouched", async () => {
  const { outFile } = await withExistingMenu();
  const listCatalog = async () => [{ type: "ITEM", id: "X", item_data: { variations: "nope" } }];
  await assert.rejects(pullMenu({ ...config, outFile, listCatalog }));
  assert.equal(await readFile(outFile, "utf8"), LAST_GOOD);
});

test("an empty menu is written, with a warning", async () => {
  const { outFile } = await withExistingMenu();
  const warnings: string[] = [];
  const menu = await pullMenu({ ...config, outFile, listCatalog: async () => [], warn: (m) => warnings.push(m) });
  assert.deepEqual(menu.items, []);
  assert.deepEqual(JSON.parse(await readFile(outFile, "utf8")).items, []);
  assert.equal(warnings.length, 1);
});
