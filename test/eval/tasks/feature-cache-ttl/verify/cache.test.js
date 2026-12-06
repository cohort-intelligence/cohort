import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cache } from '../src/cache.js'

function clock(start = 1_000) {
  let time = start
  return { now: () => time, advance: (milliseconds) => (time += milliseconds) }
}

test('expires an entry once ttl milliseconds have passed', () => {
  const time = clock()
  const cache = new Cache({ ttl: 500, now: time.now })
  cache.set('a', 1)
  time.advance(499)
  assert.equal(cache.get('a'), 1)
  assert.equal(cache.has('a'), true)
  assert.equal(cache.size, 1)
  time.advance(1)
  assert.equal(cache.get('a'), undefined)
  assert.equal(cache.has('a'), false)
  assert.equal(cache.size, 0)
})

test('restarts the ttl on set but not on get', () => {
  const time = clock()
  const cache = new Cache({ ttl: 500, now: time.now })
  cache.set('read', 1).set('written', 1)
  time.advance(400)
  assert.equal(cache.get('read'), 1)
  cache.set('written', 2)
  time.advance(100)
  assert.equal(cache.has('read'), false)
  assert.equal(cache.get('written'), 2)
  time.advance(399)
  assert.equal(cache.has('written'), true)
  time.advance(1)
  assert.equal(cache.has('written'), false)
})

test('counts only live entries and keeps them when expired ones are present', () => {
  const time = clock()
  const cache = new Cache({ capacity: 2, ttl: 500, now: time.now })
  cache.set('old', 1)
  time.advance(600)
  cache.set('b', 2).set('c', 3)
  assert.equal(cache.size, 2)
  assert.equal(cache.get('b'), 2)
  assert.equal(cache.get('c'), 3)
  assert.equal(cache.has('old'), false)
})

test('never expires entries without ttl and keeps least-recently-used eviction', () => {
  const time = clock()
  const cache = new Cache({ capacity: 2, now: time.now })
  cache.set('a', 1).set('b', 2)
  time.advance(10 ** 9)
  assert.equal(cache.get('a'), 1)
  cache.set('c', 3)
  assert.equal(cache.has('b'), false)
  assert.equal(cache.get('a'), 1)
  assert.equal(cache.get('c'), 3)
  assert.equal(cache.size, 2)
  assert.throws(() => new Cache({ capacity: 0 }), RangeError)
})

test('uses the real clock by default', () => {
  const cache = new Cache({ ttl: 60_000 })
  cache.set('a', 1)
  assert.equal(cache.get('a'), 1)
})
