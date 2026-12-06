import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canBook } from '../src/booking.js'

const existing = [{ room: 'atlas', start: 540, end: 600 }]

test('rejects a booking that overlaps an existing one in the same room', () => {
  assert.equal(canBook(existing, { room: 'atlas', start: 570, end: 630 }), false)
})

test('accepts a booking well clear of the existing one', () => {
  assert.equal(canBook(existing, { room: 'atlas', start: 660, end: 720 }), true)
})

test('rejects a booking that does not end after it starts', () => {
  assert.throws(() => canBook(existing, { room: 'atlas', start: 600, end: 600 }), RangeError)
})
