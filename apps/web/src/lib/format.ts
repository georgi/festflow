export function formatPrice(priceCents: number, locale?: string, currency = "EUR"): string {
  return new Intl.NumberFormat(locale || undefined, {
    style: "currency",
    currency
  }).format(priceCents / 100);
}
