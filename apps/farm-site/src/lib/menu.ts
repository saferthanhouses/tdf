// The online-order menu: written by scripts/pull-menu.ts from the Square catalog, read by /order at
// build time. Square is the source of truth; menu.json is only a build artifact (gitignored).
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "astro/zod";

export const menuSchema = z.object({
  generatedAt: z.iso.datetime(),
  locationId: z.string().min(1),
  items: z.array(
    z.object({
      id: z.string().min(1), // Square item ID
      name: z.string().min(1),
      description: z.string().nullable(), // plain text
      imageUrls: z.array(z.string()),
      variations: z
        .array(
          z.object({
            id: z.string().min(1), // Square variation ID; checkout will use this
            name: z.string(),
            priceCents: z.number().int().nonnegative(), // for display only: Square prices the order
            currency: z.string().length(3),
            maxQty: z.number().int().positive().nullable(), // most one order may contain; null = no limit
          }),
        )
        .min(1),
    }),
  ),
});

export type Menu = z.infer<typeof menuSchema>;
export type MenuItem = Menu["items"][number];
export type MenuVariation = MenuItem["variations"][number];

// Relative to the farm-site folder, which is the working directory for astro build and npm scripts.
export const MENU_FILE = path.join("src", "data", "menu.json");

// The menu, or null if it hasn't been pulled yet. An invalid file throws, failing the build rather
// than showing a broken menu.
export async function readMenu(file = MENU_FILE): Promise<Menu | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  return menuSchema.parse(JSON.parse(text));
}
