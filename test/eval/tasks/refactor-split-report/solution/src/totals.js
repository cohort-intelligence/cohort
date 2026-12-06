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
