import assert from 'node:assert/strict'
import { test } from 'node:test'
import { invoiceTotals, renderInvoice } from '../src/invoice.js'
import { formatCents, toCents } from '../src/money.js'
import { taxFor } from '../src/tax.js'

test('converts and formats simple amounts', () => {
  assert.equal(toCents(19.5), 1950)
  assert.equal(toCents(10), 1000)
  assert.equal(formatCents(1950), '$19.50')
  assert.equal(formatCents(-5), '-$0.05')
})

test('rounds tax to whole cents', () => {
  assert.equal(taxFor(1000, 0.0825), 83)
  assert.equal(taxFor(0, 0.2), 0)
})

test('totals an invoice', () => {
  const lines = [
    { description: 'Widget', unitPrice: 19.5, quantity: 3 },
    { description: 'Setup', unitPrice: 100, quantity: 1 },
  ]
  assert.deepEqual(invoiceTotals(lines, 0.1), { subtotal: 15850, tax: 1585, total: 17435 })
  assert.equal(renderInvoice(lines, 0.1), 'Subtotal $158.50\nTax $15.85\nTotal $174.35')
})
