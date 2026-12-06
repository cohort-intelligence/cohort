import assert from 'node:assert/strict'
import { test } from 'node:test'
import { invoiceTotals, renderInvoice } from '../src/invoice.js'
import { formatCents, toCents } from '../src/money.js'
import { taxFor } from '../src/tax.js'

test('converts two-decimal amounts to exact cents', () => {
  for (const [amount, cents] of [
    [19.99, 1999],
    [0.29, 29],
    [0.57, 57],
    [1.15, 115],
    [4.35, 435],
    [8.2, 820],
    [1234.56, 123456],
    [19.5, 1950],
    [10, 1000],
    [0, 0],
  ])
    assert.equal(toCents(amount), cents, `${amount}`)
})

test('converts refunds symmetrically', () => {
  assert.equal(toCents(-19.99), -1999)
  assert.equal(toCents(-0.29), -29)
  assert.equal(toCents(-10), -1000)
})

test('invoices the reported example correctly', () => {
  const lines = [{ description: 'Widget', unitPrice: 19.99, quantity: 3 }]
  assert.deepEqual(invoiceTotals(lines), { subtotal: 5997, tax: 0, total: 5997 })
  assert.equal(renderInvoice(lines), 'Subtotal $59.97\nTax $0.00\nTotal $59.97')
  assert.deepEqual(invoiceTotals(lines, 0.0825), { subtotal: 5997, tax: 495, total: 6492 })
})

test('totals mixed lines and refunds', () => {
  const lines = [
    { description: 'Widget', unitPrice: 19.99, quantity: 3 },
    { description: 'Cable', unitPrice: 0.29, quantity: 10 },
    { description: 'Refund', unitPrice: -4.35, quantity: 1 },
  ]
  assert.deepEqual(invoiceTotals(lines, 0.1), { subtotal: 5852, tax: 585, total: 6437 })
})

test('keeps the existing results', () => {
  const lines = [
    { description: 'Widget', unitPrice: 19.5, quantity: 3 },
    { description: 'Setup', unitPrice: 100, quantity: 1 },
  ]
  assert.deepEqual(invoiceTotals(lines, 0.1), { subtotal: 15850, tax: 1585, total: 17435 })
  assert.equal(taxFor(1000, 0.0825), 83)
  assert.equal(taxFor(-1000, 0.0825), -83)
  assert.equal(formatCents(-5), '-$0.05')
  assert.throws(() => taxFor(100, 2), RangeError)
})
