/** Sends a welcome email for the first order of the session only. */
export function installWelcome(bus, outbox = []) {
  bus.once('order.created', (order) => {
    outbox.push(`welcome ${order.customer}`)
  })
  return outbox
}
