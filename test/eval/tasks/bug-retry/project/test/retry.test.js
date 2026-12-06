import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retry } from '../src/retry.js'

test('returns the first successful result', async () => {
  assert.equal(await retry(() => 'ready'), 'ready')
})

test('retries an operation that throws', async () => {
  const seen = []
  const result = await retry((attempt) => {
    seen.push(attempt)
    if (attempt < 3) throw new Error(`attempt ${attempt} failed`)
    return 'done'
  })
  assert.equal(result, 'done')
  assert.deepEqual(seen, [1, 2, 3])
})
