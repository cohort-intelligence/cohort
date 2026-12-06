/** Converts a decimal amount such as 12.34 to an integer number of cents. */
export function toCents(amount) {
  return Math.floor(amount * 100)
}

/** Formats an integer number of cents as dollars, for example 1234 as "$12.34". */
export function formatCents(cents) {
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(cents)
  return `${sign}$${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`
}
