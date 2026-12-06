import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paginate } from '../src/paginate.mjs'

test('rejects page numbers below one', () => {
  assert.throws(() => paginate([1, 2, 3], 0, 2), RangeError)
  assert.throws(() => paginate([1, 2, 3], 1.5, 2), RangeError)
})

test('rejects page sizes below one', () => {
  assert.throws(() => paginate([1, 2, 3], 1, 0), RangeError)
})

test('reports the requested page number', () => {
  assert.equal(paginate([1, 2, 3, 4], 2, 2).page, 2)
})
