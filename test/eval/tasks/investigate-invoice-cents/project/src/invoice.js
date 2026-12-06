import { formatCents, toCents } from './money.js'
import { taxFor } from './tax.js'

/** Totals invoice lines of `{ description, unitPrice, quantity }` with a tax rate. */
export function invoiceTotals(lines, taxRate = 0) {
  const subtotal = lines.reduce((sum, line) => sum + toCents(line.unitPrice) * line.quantity, 0)
  const tax = taxFor(subtotal, taxRate)
  return { subtotal, tax, total: subtotal + tax }
}

/** Renders the totals of an invoice as text. */
export function renderInvoice(lines, taxRate = 0) {
  const { subtotal, tax, total } = invoiceTotals(lines, taxRate)
  return [
    `Subtotal ${formatCents(subtotal)}`,
    `Tax ${formatCents(tax)}`,
    `Total ${formatCents(total)}`,
  ].join('\n')
}
