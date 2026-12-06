import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paginate } from '../src/paginate.mjs'

test('the first page starts at the first item', () => {
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 1, 2), {
    items: [1, 2],
    page: 1,
    totalPages: 3,
    hasNext: true,
  })
})

test('a partial last page is counted and returned', () => {
  assert.deepEqual(paginate([1, 2, 3, 4, 5], 3, 2), {
    items: [5],
    page: 3,
    totalPages: 3,
    hasNext: false,
  })
})

test('an exact multiple has no extra page', () => {
  const last = paginate(['a', 'b', 'c', 'd'], 2, 2)
  assert.deepEqual(last.items, ['c', 'd'])
  assert.equal(last.totalPages, 2)
  assert.equal(last.hasNext, false)
})

test('an empty list has one empty page', () => {
  assert.deepEqual(paginate([], 1, 10), { items: [], page: 1, totalPages: 1, hasNext: false })
})

test('a page past the end is empty', () => {
  const beyond = paginate([1, 2, 3], 5, 2)
  assert.deepEqual(beyond.items, [])
  assert.equal(beyond.totalPages, 2)
  assert.equal(beyond.hasNext, false)
})

test('argument validation is unchanged', () => {
  assert.throws(() => paginate([1], 0, 1), RangeError)
  assert.throws(() => paginate([1], 1, 0), RangeError)
  assert.throws(() => paginate([1], 1, 1.5), RangeError)
})
