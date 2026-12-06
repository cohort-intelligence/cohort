import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retry } from '../src/retry.js'

test('retries an operation whose promise rejects', async () => {
  const seen = []
  const result = await retry(async (attempt) => {
    seen.push(attempt)
    if (attempt < 3) throw new Error(`attempt ${attempt} failed`)
    return 'done'
  })
  assert.equal(result, 'done')
  assert.deepEqual(seen, [1, 2, 3])
})

test('rejects with the last error after the allowed attempts', async () => {
  let calls = 0
  await assert.rejects(
    retry(
      () => {
        calls += 1
        return Promise.reject(new Error(`failure ${calls}`))
      },
      { attempts: 4 },
    ),
    /failure 4/,
  )
  assert.equal(calls, 4)
})

test('waits only between attempts, using the delay of the failed attempt', async () => {
  const waits = []
  const sleep = async (milliseconds) => {
    waits.push(milliseconds)
  }
  await assert.rejects(
    retry(() => Promise.reject(new Error('down')), {
      attempts: 3,
      delay: (attempt) => attempt * 100,
      sleep,
    }),
  )
  assert.deepEqual(waits, [100, 200])

  waits.length = 0
  await assert.rejects(
    retry(
      () => {
        throw new Error('down')
      },
      { attempts: 1, delay: () => 50, sleep },
    ),
  )
  assert.deepEqual(waits, [])
})

test('still returns synchronous results and retries synchronous throws', async () => {
  assert.equal(await retry(() => 'ready'), 'ready')
  let calls = 0
  assert.equal(
    await retry(() => {
      calls += 1
      if (calls === 1) throw new Error('once')
      return calls
    }),
    2,
  )
})
