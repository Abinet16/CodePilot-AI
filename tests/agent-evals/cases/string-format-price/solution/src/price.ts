/** Formats an amount in cents for display, e.g. 1999 -> "$19.99". */
export function formatPrice(cents: number, currency = "$"): string {
  return `${currency}${(cents / 100).toFixed(2)}`;
}

/** Sums line items, in cents. */
export function orderTotal(lines: Array<{ unitCents: number; quantity: number }>): number {
  return lines.reduce((sum, line) => sum + line.unitCents * line.quantity, 0);
}
