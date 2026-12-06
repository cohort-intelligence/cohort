import { describe, expect, it } from 'vitest'
import { readResponseBody } from '../../../src/main/network/response-body'

describe('bounded response cleanup', () => {
  it('releases the reader even when cancelling an oversized response fails', async () => {
    const failure = new Error('Cancel failed')
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2))
      },
      cancel() {
        throw failure
      },
    })
    await expect(
      readResponseBody(new Response(body), 1, {
        empty: 'Empty body',
        tooLarge: 'Too large',
      }),
    ).rejects.toBe(failure)
    expect(body.locked).toBe(false)
  })
})
