/** Formats an integer number of cents, for example 123456 as "$1,234.56". */
export function formatCurrency(cents) {
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(cents)
  const whole = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}$${whole}.${String(absolute % 100).padStart(2, '0')}`
}

/** Pads the cells of each row so that columns line up; the last column is right-aligned. */
export function padColumns(rows) {
  const widths = []
  for (const row of rows)
    row.forEach((cell, index) => {
      widths[index] = Math.max(widths[index] ?? 0, cell.length)
    })
  return rows.map((row) =>
    row
      .map((cell, index) =>
        index === row.length - 1 ? cell.padStart(widths[index]) : cell.padEnd(widths[index]),
      )
      .join('  '),
  )
}

/** Totals orders by status, in first-seen order, ignoring cancelled orders in the grand total. */
export function summarize(orders) {
  const byStatus = new Map()
  let total = 0
  for (const order of orders) {
    const entry = byStatus.get(order.status) ?? { status: order.status, count: 0, cents: 0 }
    entry.count += 1
    entry.cents += order.cents
    byStatus.set(order.status, entry)
    if (order.status !== 'cancelled') total += order.cents
  }
  return { statuses: [...byStatus.values()], total }
}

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
