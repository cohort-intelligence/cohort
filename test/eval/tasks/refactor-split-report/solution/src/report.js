import { formatCurrency, padColumns } from './format.js'
import { summarize } from './totals.js'

export { formatCurrency } from './format.js'
export { summarize } from './totals.js'

/** Renders the order summary as aligned text. */
export function renderReport(orders) {
  const { statuses, total } = summarize(orders)
  const rows = statuses.map((entry) => [
    entry.status,
    String(entry.count),
    formatCurrency(entry.cents),
  ])
  const lines = padColumns([['Status', 'Orders', 'Amount'], ...rows])
  return [...lines, '', `Total excluding cancelled: ${formatCurrency(total)}`].join('\n')
}
