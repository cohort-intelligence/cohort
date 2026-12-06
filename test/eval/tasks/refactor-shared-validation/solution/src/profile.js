import { validateDisplayName, validateEmail } from './validation.js'

/**
 * Returns the problems with a profile update. Only the fields present in the
 * update are checked; an empty list means it is valid.
 */
export function validateProfileUpdate(update) {
  const errors = []
  if ('email' in update) errors.push(validateEmail(update.email))
  if ('displayName' in update) errors.push(validateDisplayName(update.displayName))
  if ('bio' in update && typeof update.bio === 'string' && update.bio.length > 280) {
    errors.push('Bio must be at most 280 characters.')
  }
  return errors.filter(Boolean)
}
