/** Returns the problem with an email address, or null when it is valid. */
export function validateEmail(value) {
  return typeof value === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim())
    ? null
    : 'Enter a valid email address.'
}

/** Returns the problem with a display name, or null when it is valid. */
export function validateDisplayName(value) {
  const name = typeof value === 'string' ? value.trim() : ''
  if (name.length < 2) return 'Display name must be at least 2 characters.'
  if (name.length > 40) return 'Display name must be at most 40 characters.'
  return null
}
