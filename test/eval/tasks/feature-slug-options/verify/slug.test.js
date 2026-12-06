import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slugify } from '../src/slug.js'

test('keeps the base letter of accented characters', () => {
  assert.equal(slugify('Crème Brûlée!'), 'creme-brulee')
  assert.equal(slugify('Ångström über Niño'), 'angstrom-uber-nino')
})

test('uses a custom separator between words only', () => {
  assert.equal(slugify('Hello World', { separator: '_' }), 'hello_world')
  assert.equal(slugify('  Hello,   World!  ', { separator: '.' }), 'hello.world')
})

test('drops whole words to respect maxLength', () => {
  assert.equal(slugify('The quick brown fox', { maxLength: 12 }), 'the-quick')
  assert.equal(slugify('The quick brown fox', { maxLength: 15 }), 'the-quick-brown')
  assert.equal(slugify('The quick brown fox', { maxLength: 14 }), 'the-quick')
  assert.equal(slugify('ab cd', { maxLength: 5 }), 'ab-cd')
  assert.equal(slugify('ab cd', { maxLength: 3 }), 'ab')
  assert.equal(slugify('The quick brown fox', { maxLength: 100 }), 'the-quick-brown-fox')
})

test('cuts the first word only when it alone is too long', () => {
  assert.equal(slugify('Supercalifragilistic word', { maxLength: 5 }), 'super')
})

test('combines both options', () => {
  assert.equal(slugify('Über cool title', { separator: '_', maxLength: 9 }), 'uber_cool')
})

test('behaves as before without options', () => {
  assert.equal(slugify('Hello World'), 'hello-world')
  assert.equal(slugify('  Release 2.0: What is new?  '), 'release-2-0-what-is-new')
  assert.equal(slugify('!!!'), '')
})
