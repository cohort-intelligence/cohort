import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseArgs } from '../src/args.js'

test('reads inline values after the first equals sign', () => {
  assert.deepEqual(parseArgs(['--out=dist', '--define=KEY=VALUE', '--empty=']), {
    options: { out: 'dist', define: 'KEY=VALUE', empty: '' },
    positional: [],
  })
})

test('does not consume the next argument after an inline value', () => {
  assert.deepEqual(parseArgs(['--out=dist', 'main.js']), {
    options: { out: 'dist' },
    positional: ['main.js'],
  })
})

test('turns a negated flag off', () => {
  assert.deepEqual(parseArgs(['--no-color', '--watch']), {
    options: { color: false, watch: true },
    positional: [],
  })
  assert.deepEqual(parseArgs(['--no-cache', 'build']).options, { cache: false })
  assert.deepEqual(parseArgs(['--no-cache', 'build']).positional, ['build'])
})

test('stops parsing options at a bare double dash', () => {
  assert.deepEqual(parseArgs(['--watch', '--', '--not-an-option', 'file', '--x=1']), {
    options: { watch: true },
    positional: ['--not-an-option', 'file', '--x=1'],
  })
  assert.deepEqual(parseArgs(['run', '--', '--']), { options: {}, positional: ['run', '--'] })
})

test('keeps the existing forms working', () => {
  assert.deepEqual(parseArgs(['build', '--out', 'dist', '--watch', '--mode', 'fast']), {
    options: { out: 'dist', watch: true, mode: 'fast' },
    positional: ['build'],
  })
  assert.deepEqual(parseArgs(['--verbose']), { options: { verbose: true }, positional: [] })
})
