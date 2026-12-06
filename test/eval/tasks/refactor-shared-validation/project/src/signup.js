/** Returns the list of problems with a signup form; an empty list means it is valid. */
export function validateSignup({ email, displayName, password }) {
  const errors = []
  if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
    errors.push('Enter a valid email address.')
  }
  if (typeof displayName !== 'string' || displayName.trim().length < 2) {
    errors.push('Display name must be at least 2 characters.')
  } else if (displayName.trim().length > 40) {
    errors.push('Display name must be at most 40 characters.')
  }
  if (typeof password !== 'string' || password.length < 10) {
    errors.push('Password must be at least 10 characters.')
  }
  return errors
}
