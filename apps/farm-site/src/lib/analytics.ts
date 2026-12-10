// Custom events for Umami (components/Analytics.astro). Each does nothing when the tracker isn't on
// the page (dev, no website ID, or blocked by the visitor), so callers needn't check.
//
// The order funnel, in order; Umami's Funnel report uses these as its steps after the /order view.
// No personal details go in event data.
export const ORDER_EVENTS = {
  itemsChosen: "order-items-chosen", // the first item added
  details: "order-details", // continued to their details
  review: "order-review", // continued to review and pay
  placed: "order-placed", // paid the deposit; the order went through
  error: "order-error", // an order that was refused (data: the API's error code)
} as const;

type EventData = Record<string, string | number>;
type Umami = { track(event: string, data?: EventData): void };

// Whether the tracker took it (false: not loaded, or not on the page)
export function track(event: string, data?: EventData) {
  const umami = (window as unknown as { umami?: Umami }).umami;
  umami?.track(event, data);
  return Boolean(umami);
}

// Funnel steps count once per visit to the page, however often they go back and forth
const sent = new Set<string>();
export function trackOnce(event: string) {
  if (!sent.has(event) && track(event)) sent.add(event);
}
