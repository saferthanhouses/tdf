// One place for farm-wide details. Change these and the whole site updates.
export const site = {
  name: "Thistledown Farm", 
	tagline: "Welcome to Thistledown Farm",
  description:
    "Farming on the edge of nature. A patch of rugged hillside in the Catskills mountains. We believe that the best food is A small, diversified family farm in Bloomville, NY. We raise animals on pasture and cook them into good food — and we're opening the farm up for workshops, gatherings and farm stays.",
  location: "Delaware County, NY",
	address: "624 Brownell Road, Bloomville, NY 13739",
  email: "hello@thistledownfarm.org", 
  instagram: "https://instagram.com/thistledownfarm_ny", // e.g. "https://instagram.com/yourfarm"
  certifications: [],
};

// The notice in the bar across the top of every page (not shown on the page it links to).
// Set to null to hide the bar.
export const announcement: { text: string; linkText: string; href: string } | null = {
  text: "Winter deliveries are now live!",
  linkText: "Order for local pickup",
  href: "/order",
};

// Header navigation. Add a Markdown file in src/content/pages/ and list it here.
// `match` marks the item as current on related pages too.
export const nav: { label: string; href: string; match?: string[] }[] = [
  { label: "Order", href: "/order" },
  { label: "Our Practices", href: "/practices" },
  { label: "Farmers Markets", href: "/markets" },
  { label: "Farm Stays", href: "/stay" },
  { label: "Contact", href: "/contact" },
];
