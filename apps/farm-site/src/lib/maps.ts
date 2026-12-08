// Google Maps links for a pickup stop's address. Both work without an API key: the embed is the
// classic `output=embed` map (undocumented but long-standing), the link is the documented Maps URL.
// Addresses should be complete enough to find on their own (street or park, and the borough/city).

export const mapEmbedUrl = (address: string) =>
  `https://www.google.com/maps?q=${encodeURIComponent(address)}&output=embed`;

export const mapLinkUrl = (address: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
