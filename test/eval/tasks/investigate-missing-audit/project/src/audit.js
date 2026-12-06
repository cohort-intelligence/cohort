/** Records every created order. */
export function installAudit(bus, log = []) {
  bus.on('order.created', (order) => {
    log.push(`order ${order.id} created for ${order.customer}`)
  })
  return log
}
