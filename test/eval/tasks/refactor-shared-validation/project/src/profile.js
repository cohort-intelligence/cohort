/**
 * Returns the problems with a profile update. Only the fields present in the
 * update are checked; an empty list means it is valid.
 */
export function validateProfileUpdate(update) {
  const errors = []
  if ('email' in update) {
    const email = update.email
    const valid = typeof email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())
    if (!valid) errors.push('Enter a valid email address.')
  }
  if ('displayName' in update) {
    const name = typeof update.displayName === 'string' ? update.displayName.trim() : ''
    if (name.length < 2) errors.push('Display name must be at least 2 characters.')
    if (name.length > 40) errors.push('Display name must be at most 40 characters.')
  }
  if ('bio' in update && typeof update.bio === 'string' && update.bio.length > 280) {
    errors.push('Bio must be at most 280 characters.')
  }
  return errors
}
