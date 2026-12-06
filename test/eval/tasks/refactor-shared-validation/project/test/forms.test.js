import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateProfileUpdate } from '../src/profile.js'
import { validateSignup } from '../src/signup.js'

test('accepts a valid signup', () => {
  assert.deepEqual(
    validateSignup({ email: 'ada@example.test', displayName: 'Ada', password: 'correct horse' }),
    [],
  )
})

test('reports every signup problem in field order', () => {
  assert.deepEqual(validateSignup({ email: 'ada', displayName: 'A', password: 'short' }), [
    'Enter a valid email address.',
    'Display name must be at least 2 characters.',
    'Password must be at least 10 characters.',
  ])
})

test('checks only the fields present in a profile update', () => {
  assert.deepEqual(validateProfileUpdate({ bio: 'Mathematician' }), [])
  assert.deepEqual(validateProfileUpdate({ email: 'nope', displayName: 'x'.repeat(41) }), [
    'Enter a valid email address.',
    'Display name must be at most 40 characters.',
  ])
})
