// Raw Square catalog (ListCatalog objects) -> the online-order menu. Pure, so it's tested against
// fixture JSON in transform.test.ts.
import { z } from "astro/zod";
import type { Menu, MenuItem, MenuVariation } from "../../src/lib/menu.ts";

// Only the fields we use. Unknown fields are ignored; a field we use with the wrong shape fails the
// parse, so a changed API fails the pull instead of producing a wrong menu.
const money = z.object({ amount: z.number().int(), currency: z.string() });
const attributeValue = z.object({
  custom_attribute_definition_id: z.string().optional(),
  boolean_value: z.boolean().optional(),
  number_value: z.string().optional(), // a decimal as a string, e.g. "4"
});
const placement = {
  id: z.string(),
  is_deleted: z.boolean().optional(),
  present_at_all_locations: z.boolean().optional(),
  present_at_location_ids: z.array(z.string()).optional(),
  absent_at_location_ids: z.array(z.string()).optional(),
  custom_attribute_values: z.record(z.string(), attributeValue).optional(),
};
const variation = z.object({
  ...placement,
  type: z.literal("ITEM_VARIATION"),
  item_variation_data: z.object({
    name: z.string().optional(),
    ordinal: z.number().optional(),
    pricing_type: z.string().optional(),
    price_money: money.optional(),
    location_overrides: z
      .array(
        z.object({
          location_id: z.string().optional(),
          pricing_type: z.string().optional(),
          price_money: money.optional(),
        }),
      )
      .optional(),
  }),
});
const item = z.object({
  ...placement,
  type: z.literal("ITEM"),
  item_data: z.object({
    name: z.string().optional(),
    description_plaintext: z.string().optional(),
    description: z.string().optional(), // deprecated, kept as a fallback
    image_ids: z.array(z.string()).optional(),
    is_archived: z.boolean().optional(),
    variations: z.array(variation).optional(),
  }),
});
const image = z.object({ id: z.string(), type: z.literal("IMAGE"), image_data: z.object({ url: z.string().optional() }) });
const anyObject = z.object({ type: z.string() }).loose();

type SquareObject = z.infer<typeof variation> | z.infer<typeof item>;

export interface MenuConfig {
  locationId: string;
  orderableAttributeId: string; // definition ID of online_orderable
  maxQtyAttributeId: string; // definition ID of max_qty
}

// Square's location rules: present everywhere except absent_at_location_ids, or (when
// present_at_all_locations is false) only at present_at_location_ids. The default is everywhere.
function presentAt(o: SquareObject, locationId: string) {
  return o.present_at_all_locations === false
    ? (o.present_at_location_ids ?? []).includes(locationId)
    : !(o.absent_at_location_ids ?? []).includes(locationId);
}

// Look values up by definition ID, not by map key: the key gets an app-ID prefix when another
// application created the definition.
function attribute(o: SquareObject, definitionId: string) {
  return Object.values(o.custom_attribute_values ?? {}).find((v) => v.custom_attribute_definition_id === definitionId);
}

function maxQtyOf(o: SquareObject, definitionId: string): number | undefined {
  const raw = attribute(o, definitionId)?.number_value;
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(n) : undefined;
}

export function buildMenu(rawObjects: unknown[], config: MenuConfig, now = new Date()): Menu {
  // Dispatch on type so an ITEM or IMAGE that doesn't parse throws, rather than being skipped.
  const squareItems: z.infer<typeof item>[] = [];
  const imageUrls = new Map<string, string>();
  for (const raw of rawObjects) {
    const { type } = anyObject.parse(raw);
    if (type === "ITEM") squareItems.push(item.parse(raw));
    else if (type === "IMAGE") {
      const img = image.parse(raw);
      if (img.image_data.url) imageUrls.set(img.id, img.image_data.url);
    }
  }

  const items: MenuItem[] = [];
  for (const it of squareItems) {
    const data = it.item_data;
    if (it.is_deleted || data.is_archived || !data.name || !presentAt(it, config.locationId)) continue;

    const variations: (MenuVariation & { ordinal: number })[] = [];
    for (const v of data.variations ?? []) {
      if (v.is_deleted || !presentAt(v, config.locationId)) continue;

      // The variation's own value wins over the item's; unset on both means not orderable.
      const orderable =
        attribute(v, config.orderableAttributeId)?.boolean_value ??
        attribute(it, config.orderableAttributeId)?.boolean_value ??
        false;
      const maxQty = maxQtyOf(v, config.maxQtyAttributeId) ?? maxQtyOf(it, config.maxQtyAttributeId) ?? null;
      if (!orderable || (maxQty !== null && maxQty <= 0)) continue;

      // A location override can change the price; variable pricing has no price to show.
      const vd = v.item_variation_data;
      const override = vd.location_overrides?.find((lo) => lo.location_id === config.locationId);
      const pricingType = override?.pricing_type ?? vd.pricing_type;
      const price = override?.price_money ?? vd.price_money;
      if (pricingType === "VARIABLE_PRICING" || !price || price.amount < 0) continue;

      variations.push({
        id: v.id,
        name: vd.name ?? "",
        priceCents: price.amount,
        currency: price.currency,
        maxQty,
        ordinal: vd.ordinal ?? Number.MAX_SAFE_INTEGER,
      });
    }
    if (!variations.length) continue;

    variations.sort((a, b) => a.ordinal - b.ordinal || a.name.localeCompare(b.name));
    const description = (data.description_plaintext ?? data.description ?? "").trim();
    items.push({
      id: it.id,
      name: data.name,
      description: description || null,
      imageUrls: (data.image_ids ?? []).flatMap((id) => imageUrls.get(id) ?? []),
      variations: variations.map(({ ordinal: _ordinal, ...rest }) => rest),
    });
  }

  items.sort((a, b) => a.name.localeCompare(b.name));
  return { generatedAt: now.toISOString(), locationId: config.locationId, items };
}
