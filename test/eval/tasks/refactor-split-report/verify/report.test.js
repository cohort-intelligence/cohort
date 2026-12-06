import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { run } from '../src/cli.js'
import * as report from '../src/report.js'

const orders = [
  { status: 'paid', cents: 125000 },
  { status: 'pending', cents: 4999 },
  { status: 'cancelled', cents: 1234567 },
  { status: 'paid', cents: 50 },
  { status: 'refunded', cents: -2500 },
]

test('the new modules own formatting and totals', async () => {
  const format = await import('../src/format.js')
  const totals = await import('../src/totals.js')
  assert.equal(format.formatCurrency(123456), '$1,234.56')
  assert.equal(format.formatCurrency(-2500), '-$25.00')
  assert.equal(format.formatCurrency(0), '$0.00')
  assert.deepEqual(
    format.padColumns([
      ['a', 'bbb', '1'],
      ['cccc', 'd', '22'],
    ]),
    ['a     bbb   1', 'cccc  d    22'],
  )
  assert.deepEqual(totals.summarize(orders).total, 127549)
  // Callers of report.js keep the very same functions.
  assert.equal(report.formatCurrency, format.formatCurrency)
  assert.equal(report.summarize, totals.summarize)
})

test('report.js re-exports the helpers instead of defining them', async () => {
  const source = await readFile(new URL('../src/report.js', import.meta.url), 'utf8')
  assert.equal(/function\s+(formatCurrency|padColumns|summarize)\b/.test(source), false)
  assert.equal(/(const|let|var)\s+(formatCurrency|padColumns|summarize)\b/.test(source), false)
  assert.equal(typeof report.renderReport, 'function')
})

test('totals are unchanged', () => {
  assert.deepEqual(report.summarize(orders), {
    statuses: [
      { status: 'paid', count: 2, cents: 125050 },
      { status: 'pending', count: 1, cents: 4999 },
      { status: 'cancelled', count: 1, cents: 1234567 },
      { status: 'refunded', count: 1, cents: -2500 },
    ],
    total: 127549,
  })
  assert.deepEqual(report.summarize([]), { statuses: [], total: 0 })
})

test('the rendered report is byte-for-byte identical', () => {
  assert.equal(
    report.renderReport(orders),
    [
      'Status     Orders      Amount',
      'paid       2        $1,250.50',
      'pending    1           $49.99',
      'cancelled  1       $12,345.67',
      'refunded   1          -$25.00',
      '',
      'Total excluding cancelled: $1,275.49',
    ].join('\n'),
  )
  assert.equal(
    report.renderReport([]),
    ['Status  Orders  Amount', '', 'Total excluding cancelled: $0.00'].join('\n'),
  )
  assert.equal(run(orders, ['--total']), '$1,275.49')
  assert.equal(run(orders), report.renderReport(orders))
})
