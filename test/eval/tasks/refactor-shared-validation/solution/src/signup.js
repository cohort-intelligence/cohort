import { validateDisplayName, validateEmail } from './validation.js'

/** Returns the list of problems with a signup form; an empty list means it is valid. */
export function validateSignup({ email, displayName, password }) {
  const errors = [validateEmail(email), validateDisplayName(displayName)].filter(Boolean)
  if (typeof password !== 'string' || password.length < 10) {
    errors.push('Password must be at least 10 characters.')
  }
  return errors
}
