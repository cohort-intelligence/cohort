import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cache } from '../src/cache.js'

test('stores and returns values', () => {
  const cache = new Cache()
  cache.set('a', 1).set('b', 2)
  assert.equal(cache.get('a'), 1)
  assert.equal(cache.has('b'), true)
  assert.equal(cache.get('missing'), undefined)
  assert.equal(cache.size, 2)
})

test('evicts the least recently used entry when full', () => {
  const cache = new Cache({ capacity: 2 })
  cache.set('a', 1).set('b', 2)
  cache.get('a')
  cache.set('c', 3)
  assert.equal(cache.has('b'), false)
  assert.equal(cache.get('a'), 1)
  assert.equal(cache.get('c'), 3)
})

test('rejects an invalid capacity', () => {
  assert.throws(() => new Cache({ capacity: 0 }), RangeError)
})
