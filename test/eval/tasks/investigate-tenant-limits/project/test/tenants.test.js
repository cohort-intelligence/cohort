import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deepMerge } from '../src/merge.js'
import { createTenant } from '../src/tenants.js'

test('merges nested settings and replaces arrays', () => {
  assert.deepEqual(deepMerge({ a: { b: 1, c: 2 }, list: [1, 2] }, { a: { c: 3 }, list: [9] }), {
    a: { b: 1, c: 3 },
    list: [9],
  })
})

test('describes a tenant created with the documented defaults', () => {
  const tenant = createTenant('acme')
  assert.equal(tenant.describe(), 'acme: standard, 5 seats, 10 projects, regions eu')
  assert.equal(tenant.canAddSeat(4), true)
  assert.equal(tenant.canAddSeat(5), false)
})
