// Online pre-orders: the shapes farm-api returns (apps/farm-api/src/orders), and fetching the menu
// at request time. FARM_API_URL is farm-api as the server sees it (http://farm-api:3002 on the
// Droplet; localhost in dev). The browser posts orders to /api on this same domain.

export interface OrderVariation {
  id: string;
  name: string;
  pricing: "fixed" | "per_lb";
  unitPriceCents: number;
  avgWeightLb: number | null;
  estPriceCents: number;
  priceText: string;
  maxQty: number | null;
  soldOut: boolean;
}

export interface OrderRun {
  id: number;
  name: string;
  orderDeadline: string;
  deadlineText: string;
  depositCents: number;
  stops: { id: number; name: string; address: string; instructions: string | null; pickupStart: string; pickupEnd: string; windowText: string }[];
  items: OrderItem[];
}

export interface OrderItem {
  squareItemId: string;
  name: string;
  category: string | null; // the Square category it's listed under; null: none
  description: string | null;
  imageUrls: string[];
  variations: OrderVariation[];
}

// Items without a category, when others have one
export const OTHER_CATEGORY = "Other";

// The menu's items under their category headings, in the menu's order (farm-api sorts by category,
// uncategorized last). null when no item has a category: the page then lists them without headings.
export function itemsByCategory(items: OrderItem[]): { name: string; items: OrderItem[] }[] | null {
  if (items.every(item => item.category === null)) return null;
  const groups = new Map<string, OrderItem[]>();
  for (const item of items) {
    const name = item.category ?? OTHER_CATEGORY;
    groups.set(name, [...(groups.get(name) ?? []), item]);
  }
  return [...groups].map(([name, grouped]) => ({ name, items: grouped }));
}

// The variation name to show, "" for none. An item with one variation shows just the item's name:
// Square calls that variation "Regular", which isn't worth showing.
export const variationName = (item: OrderItem, v: OrderVariation) =>
  item.variations.length > 1 ? v.name : "";

// Square's card form (Web Payments SDK): public values, from farm-api's settings
export interface OrderPayments {
  applicationId: string;
  locationId: string;
  sdkUrl: string;
}

export type OrderMenuResult =
  | { ok: true; enabled: boolean; payments: OrderPayments | null; run: OrderRun | null }
  | { ok: false };

export async function fetchOrderMenu(): Promise<OrderMenuResult> {
  const base = process.env.FARM_API_URL ?? "http://localhost:3002";
  try {
    const res = await fetch(`${base}/api/order-menu`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { enabled: boolean; payments?: OrderPayments | null; run: OrderRun | null };
    return { ok: true, enabled: body.enabled, payments: body.payments ?? null, run: body.run };
  } catch (err) {
    console.error(`order menu unavailable: ${err instanceof Error ? err.message : err}`);
    return { ok: false };
  }
}

export const dollars = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
