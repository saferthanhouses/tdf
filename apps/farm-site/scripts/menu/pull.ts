// Pulls the Square catalog and writes menu.json. Any failure throws before the file is touched:
// the new menu goes to a temp file, is validated, then renamed into place, so a failed pull never
// blanks out the last good menu.
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { menuSchema, type Menu } from "../../src/lib/menu.ts";
import { buildMenu, type MenuConfig } from "./transform.ts";

export interface PullOptions extends MenuConfig {
  listCatalog: (types: string[]) => Promise<unknown[]>;
  outFile: string;
  warn?: (message: string) => void;
}

export async function pullMenu({ listCatalog, outFile, warn = console.warn, ...config }: PullOptions): Promise<Menu> {
  // ITEM includes each item's variations; IMAGE gives the image URLs.
  const objects = await listCatalog(["ITEM", "IMAGE"]);
  const menu = menuSchema.parse(buildMenu(objects, config));
  if (!menu.items.length) warn("The menu is empty: nothing is marked available to order online.");

  await mkdir(path.dirname(outFile), { recursive: true });
  const temp = `${outFile}.${process.pid}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(menu, null, 2) + "\n");
    await rename(temp, outFile); // atomic on the same filesystem
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
  return menu;
}
