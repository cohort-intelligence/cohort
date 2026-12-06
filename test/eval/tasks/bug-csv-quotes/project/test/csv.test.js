import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse, parseLine } from '../src/csv.js'

test('splits a plain line and trims unquoted fields', () => {
  assert.deepEqual(parseLine('ada, 36 ,london'), ['ada', '36', 'london'])
})

test('removes the quotes around a simple quoted field', () => {
  assert.deepEqual(parseLine('"ada",36'), ['ada', '36'])
})

test('maps rows to objects by header name', () => {
  assert.deepEqual(parse('name,age\nada,36\ngrace,45\n'), [
    { name: 'ada', age: '36' },
    { name: 'grace', age: '45' },
  ])
})
