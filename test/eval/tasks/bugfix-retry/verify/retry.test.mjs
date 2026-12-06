import assert from 'node:assert/strict'
import { test } from 'node:test'
import { retry } from '../src/retry.mjs'

function recorder() {
  const delays = []
  return { delays, sleep: async (milliseconds) => void delays.push(milliseconds) }
}

test('retries rejected promises until one attempt succeeds', async () => {
  const calls = []
  const { delays, sleep } = recorder()
  const result = await retry(
    async (attempt) => {
      calls.push(attempt)
      if (attempt < 3) throw new Error(`attempt ${attempt} failed`)
      return 'done'
    },
    { attempts: 5, delayMs: 25, sleep },
  )
  assert.equal(result, 'done')
  assert.deepEqual(calls, [1, 2, 3])
  assert.deepEqual(delays, [25, 25])
})

test('retries synchronous throws as well', async () => {
  let calls = 0
  const { sleep } = recorder()
  const result = await retry(
    () => {
      calls += 1
      if (calls === 1) throw new TypeError('first call throws')
      return calls
    },
    { sleep },
  )
  assert.equal(result, 2)
})

test('rejects with the last error after exactly the allowed attempts', async () => {
  const errors = [new Error('one'), new Error('two'), new Error('three')]
  const { delays, sleep } = recorder()
  let calls = 0
  await assert.rejects(
    retry(async () => Promise.reject(errors[calls++]), { attempts: 3, delayMs: 10, sleep }),
    (error) => error === errors[2],
  )
  assert.equal(calls, 3)
  assert.deepEqual(delays, [10, 10])
})

test('a single allowed attempt never sleeps', async () => {
  const { delays, sleep } = recorder()
  const failure = new Error('only attempt')
  await assert.rejects(
    retry(
      () => {
        throw failure
      },
      { attempts: 1, sleep },
    ),
    (error) => error === failure,
  )
  assert.deepEqual(delays, [])
})

test('an immediate success is returned without waiting', async () => {
  const { delays, sleep } = recorder()
  assert.equal(await retry(async () => 'ready', { sleep }), 'ready')
  assert.deepEqual(delays, [])
})
