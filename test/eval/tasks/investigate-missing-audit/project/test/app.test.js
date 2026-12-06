import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/app.js'
import { EventBus } from '../src/bus.js'

test('calls listeners in registration order and supports removal', () => {
  const bus = new EventBus()
  const calls = []
  bus.on('ping', (value) => calls.push(`a${value}`))
  const remove = bus.on('ping', (value) => calls.push(`b${value}`))
  assert.equal(bus.emit('ping', 1), 2)
  remove()
  assert.equal(bus.emit('ping', 2), 1)
  assert.deepEqual(calls, ['a1', 'b1', 'a2'])
})

test('sends one welcome email per session', () => {
  const app = createApp()
  app.createOrder('ada')
  app.createOrder('grace')
  assert.deepEqual(app.outbox, ['welcome ada'])
})

test('audits orders after the first', () => {
  const app = createApp()
  app.createOrder('ada')
  app.createOrder('grace')
  assert.equal(app.audit.at(-1), 'order 2 created for grace')
})
