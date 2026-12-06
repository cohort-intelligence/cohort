import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canBook, overlaps } from '../src/booking.js'

const existing = [
  { room: 'atlas', start: 540, end: 600 },
  { room: 'boreal', start: 600, end: 660 },
]

test('accepts bookings that only touch an existing one', () => {
  assert.equal(canBook(existing, { room: 'atlas', start: 600, end: 660 }), true)
  assert.equal(canBook(existing, { room: 'atlas', start: 480, end: 540 }), true)
  assert.equal(overlaps({ start: 540, end: 600 }, { start: 600, end: 660 }), false)
  assert.equal(overlaps({ start: 600, end: 660 }, { start: 540, end: 600 }), false)
})

test('still rejects real double bookings', () => {
  assert.equal(canBook(existing, { room: 'atlas', start: 540, end: 600 }), false)
  assert.equal(canBook(existing, { room: 'atlas', start: 550, end: 560 }), false)
  assert.equal(canBook(existing, { room: 'atlas', start: 500, end: 700 }), false)
  assert.equal(canBook(existing, { room: 'atlas', start: 599, end: 601 }), false)
  assert.equal(canBook(existing, { room: 'atlas', start: 539, end: 541 }), false)
})

test('treats rooms independently and validates the request', () => {
  assert.equal(canBook(existing, { room: 'cedar', start: 540, end: 600 }), true)
  assert.equal(canBook(existing, { room: 'boreal', start: 540, end: 600 }), true)
  assert.throws(() => canBook(existing, { room: 'atlas', start: 600, end: 590 }), RangeError)
})
