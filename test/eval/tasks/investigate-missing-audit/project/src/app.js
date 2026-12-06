import { installAudit } from './audit.js'
import { EventBus } from './bus.js'
import { installWelcome } from './welcome.js'

/** Wires the plugins of one session together. */
export function createApp() {
  const bus = new EventBus()
  const outbox = installWelcome(bus)
  const audit = installAudit(bus)
  let nextId = 1
  return {
    audit,
    outbox,
    createOrder(customer) {
      const order = { id: nextId++, customer }
      bus.emit('order.created', order)
      return order
    },
  }
}
