import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retry } from '../src/retry.mjs'

test('returns the result of an operation that succeeds immediately', async () => {
  assert.equal(await retry(async () => 'ready'), 'ready')
})

test('does not sleep when the first attempt succeeds', async () => {
  let sleeps = 0
  await retry(() => 1, { sleep: async () => void sleeps++ })
  assert.equal(sleeps, 0)
})
