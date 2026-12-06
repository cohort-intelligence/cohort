import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paginate } from '../src/paginate.js'

const eleven = Array.from({ length: 11 }, (_, index) => index + 1)

test('counts a partial last page and makes it reachable', () => {
  assert.equal(paginate(eleven, 1, 5).totalPages, 3)
  assert.equal(paginate(eleven, 2, 5).hasNext, true)
  assert.deepEqual(paginate(eleven, 3, 5), { items: [11], page: 3, totalPages: 3, hasNext: false })
})

test('keeps evenly divided and empty lists correct', () => {
  assert.deepEqual(paginate(eleven.slice(0, 10), 2, 5), {
    items: [6, 7, 8, 9, 10],
    page: 2,
    totalPages: 2,
    hasNext: false,
  })
  assert.deepEqual(paginate([], 1, 5), { items: [], page: 1, totalPages: 0, hasNext: false })
  assert.equal(paginate([1], 1, 5).totalPages, 1)
})

test('still rejects invalid arguments', () => {
  assert.throws(() => paginate(eleven, 0, 5), RangeError)
  assert.throws(() => paginate(eleven, 1, 0), RangeError)
})
