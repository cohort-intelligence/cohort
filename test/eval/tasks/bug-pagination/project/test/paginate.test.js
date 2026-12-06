import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paginate } from '../src/paginate.js'

const items = Array.from({ length: 10 }, (_, index) => index + 1)

test('returns the requested page of a list that divides evenly', () => {
  assert.deepEqual(paginate(items, 1, 5), {
    items: [1, 2, 3, 4, 5],
    page: 1,
    totalPages: 2,
    hasNext: true,
  })
  assert.deepEqual(paginate(items, 2, 5).items, [6, 7, 8, 9, 10])
  assert.equal(paginate(items, 2, 5).hasNext, false)
})

test('rejects page numbers and sizes that are not positive integers', () => {
  assert.throws(() => paginate(items, 0, 5), RangeError)
  assert.throws(() => paginate(items, 1, 0), RangeError)
  assert.throws(() => paginate(items, 1.5, 5), RangeError)
})
