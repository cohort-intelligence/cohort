import assert from 'node:assert/strict'
import { test } from 'node:test'
import { slugify } from '../src/slug.js'

test('joins lower-cased words with hyphens', () => {
  assert.equal(slugify('Hello World'), 'hello-world')
  assert.equal(slugify('  Release 2.0: What is new?  '), 'release-2-0-what-is-new')
})

test('returns an empty slug when nothing usable remains', () => {
  assert.equal(slugify('!!!'), '')
})
