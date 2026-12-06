import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse, parseLine } from '../src/csv.js'

test('keeps commas inside quoted fields', () => {
  assert.deepEqual(parseLine('"Doe, Jane",42'), ['Doe, Jane', '42'])
  assert.deepEqual(parseLine('1,"a,b,c",2'), ['1', 'a,b,c', '2'])
})

test('turns doubled quotes inside a quoted field into one quote', () => {
  assert.deepEqual(parseLine('"say ""hi""",x'), ['say "hi"', 'x'])
  assert.deepEqual(parseLine('"""quoted"""'), ['"quoted"'])
})

test('keeps the content of quoted fields exactly and trims unquoted ones', () => {
  assert.deepEqual(parseLine('" padded ", plain '), [' padded ', 'plain'])
  assert.deepEqual(parseLine('ada, 36 ,london'), ['ada', '36', 'london'])
})

test('keeps empty fields', () => {
  assert.deepEqual(parseLine('a,,b'), ['a', '', 'b'])
  assert.deepEqual(parseLine('a,"",b'), ['a', '', 'b'])
  assert.deepEqual(parseLine('a,b,'), ['a', 'b', ''])
})

test('parses rows with quoted fields into objects', () => {
  assert.deepEqual(parse('name,city\r\n"Doe, Jane","Paris, FR"\r\nada,london\r\n'), [
    { name: 'Doe, Jane', city: 'Paris, FR' },
    { name: 'ada', city: 'london' },
  ])
})
