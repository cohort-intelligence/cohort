import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseArgs } from '../src/args.js'

test('reads option values, switches and positional arguments', () => {
  assert.deepEqual(parseArgs(['build', '--out', 'dist', '--watch', '--mode', 'fast']), {
    options: { out: 'dist', watch: true, mode: 'fast' },
    positional: ['build'],
  })
})

test('treats a trailing option as a switch', () => {
  assert.deepEqual(parseArgs(['--verbose']), { options: { verbose: true }, positional: [] })
})
