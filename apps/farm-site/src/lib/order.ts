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
  items: { squareItemId: string; name: string; description: string | null; imageUrls: string[]; variations: OrderVariation[] }[];
}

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
