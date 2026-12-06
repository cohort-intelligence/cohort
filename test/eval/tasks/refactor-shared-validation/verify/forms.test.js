import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { validateProfileUpdate } from '../src/profile.js'
import { validateSignup } from '../src/signup.js'

const EMAIL = 'Enter a valid email address.'
const SHORT = 'Display name must be at least 2 characters.'
const LONG = 'Display name must be at most 40 characters.'
const PASSWORD = 'Password must be at least 10 characters.'

test('the shared module exposes both rules', async () => {
  const { validateEmail, validateDisplayName } = await import('../src/validation.js')
  assert.equal(validateEmail('ada@example.test'), null)
  assert.equal(validateEmail('  ada@example.test  '), null)
  for (const invalid of ['ada', 'ada@example', 'a b@example.test', '@example.test', '', 42, null])
    assert.equal(validateEmail(invalid), EMAIL)
  assert.equal(validateDisplayName('Ada'), null)
  assert.equal(validateDisplayName(' Al '), null)
  assert.equal(validateDisplayName('x'.repeat(40)), null)
  for (const invalid of ['A', ' A ', '', undefined, 7])
    assert.equal(validateDisplayName(invalid), SHORT)
  assert.equal(validateDisplayName('x'.repeat(41)), LONG)
})

test('both forms use the shared module instead of their own copies', async () => {
  for (const file of ['signup.js', 'profile.js']) {
    const source = await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8')
    assert.match(source, /from\s+['"]\.\/validation\.js['"]/, `${file} imports the shared module`)
    assert.equal(source.includes('@[^'), false, `${file} keeps no copy of the email pattern`)
    assert.equal(/must be at (least 2|most 40)/.test(source), false, `${file} keeps no name rule`)
  }
})

test('signup results are unchanged', () => {
  const valid = { email: 'ada@example.test', displayName: 'Ada', password: 'correct horse' }
  assert.deepEqual(validateSignup(valid), [])
  assert.deepEqual(validateSignup({ ...valid, email: ' ada@example.test ' }), [])
  assert.deepEqual(validateSignup({ email: 'ada', displayName: 'A', password: 'short' }), [
    EMAIL,
    SHORT,
    PASSWORD,
  ])
  assert.deepEqual(validateSignup({ ...valid, displayName: 'x'.repeat(41) }), [LONG])
  assert.deepEqual(validateSignup({}), [EMAIL, SHORT, PASSWORD])
  assert.deepEqual(validateSignup({ ...valid, password: 1234567890 }), [PASSWORD])
})

test('profile update results are unchanged', () => {
  assert.deepEqual(validateProfileUpdate({}), [])
  assert.deepEqual(validateProfileUpdate({ bio: 'Mathematician' }), [])
  assert.deepEqual(validateProfileUpdate({ bio: 'x'.repeat(281) }), [
    'Bio must be at most 280 characters.',
  ])
  assert.deepEqual(validateProfileUpdate({ email: 'nope', displayName: 'x'.repeat(41) }), [
    EMAIL,
    LONG,
  ])
  assert.deepEqual(validateProfileUpdate({ email: undefined, displayName: null }), [EMAIL, SHORT])
  assert.deepEqual(validateProfileUpdate({ displayName: ' Al ', email: 'al@example.test' }), [])
})
