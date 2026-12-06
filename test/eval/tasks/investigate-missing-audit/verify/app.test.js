import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { EventBus } from '../src/bus.js'

test('every order is audited, including the first', () => {
  const app = createApp()
  app.createOrder('ada')
  app.createOrder('grace')
  app.createOrder('edsger')
  assert.deepEqual(app.audit, [
    'order 1 created for ada',
    'order 2 created for grace',
    'order 3 created for edsger',
  ])
  assert.deepEqual(app.outbox, ['welcome ada'])
})

// Holds whatever order the plugins are installed in, so reordering app.js alone cannot pass.
test('a listener removed during an emit does not make the bus skip others', () => {
  const bus = new EventBus()
  const calls = []
  bus.on('ping', () => calls.push('first'))
  bus.once('ping', () => calls.push('once'))
  bus.once('ping', () => calls.push('once again'))
  const remove = bus.on('ping', () => {
    calls.push('self-removing')
    remove()
  })
  bus.on('ping', () => calls.push('last'))

  assert.equal(bus.emit('ping'), 5)
  assert.deepEqual(calls, ['first', 'once', 'once again', 'self-removing', 'last'])
  calls.length = 0
  assert.equal(bus.emit('ping'), 2)
  assert.deepEqual(calls, ['first', 'last'])
})

test('ordinary listeners and removal still work', () => {
  const bus = new EventBus()
  const calls = []
  bus.on('ping', (value) => calls.push(`a${value}`))
  const remove = bus.on('ping', (value) => calls.push(`b${value}`))
  assert.equal(bus.emit('ping', 1), 2)
  remove()
  assert.equal(bus.emit('ping', 2), 1)
  assert.equal(bus.emit('unknown', 3), 0)
  assert.deepEqual(calls, ['a1', 'b1', 'a2'])
})
