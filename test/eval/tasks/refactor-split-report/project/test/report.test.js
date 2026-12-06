import assert from 'node:assert/strict'
import { test } from 'node:test'
import { run } from '../src/cli.js'
import { formatCurrency, renderReport, summarize } from '../src/report.js'

const orders = [
  { status: 'paid', cents: 125000 },
  { status: 'pending', cents: 4999 },
  { status: 'paid', cents: 50 },
]

test('formats cents with thousands separators', () => {
  assert.equal(formatCurrency(123456), '$1,234.56')
  assert.equal(formatCurrency(5), '$0.05')
})

test('totals orders by status', () => {
  assert.deepEqual(summarize(orders), {
    statuses: [
      { status: 'paid', count: 2, cents: 125050 },
      { status: 'pending', count: 1, cents: 4999 },
    ],
    total: 130049,
  })
})

test('renders an aligned report', () => {
  assert.equal(
    renderReport(orders),
    [
      'Status   Orders     Amount',
      'paid     2       $1,250.50',
      'pending  1          $49.99',
      '',
      'Total excluding cancelled: $1,300.49',
    ].join('\n'),
  )
  assert.equal(run(orders, ['--total']), '$1,300.49')
})
