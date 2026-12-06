/** Tax in cents for a subtotal in cents, rounded half away from zero. */
export function taxFor(subtotalCents, rate) {
  if (rate < 0 || rate > 1) throw new RangeError('rate must be between 0 and 1')
  const tax = Math.abs(subtotalCents) * rate
  return Math.sign(subtotalCents) * Math.round(tax)
}
