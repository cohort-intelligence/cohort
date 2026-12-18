import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { fetchPreviewImage } from '../../../src/main/network/preview-image'

const get = vi.hoisted(() => vi.fn())
vi.mock('node:https', () => ({ get }))

it('reads a direct response but does not follow a redirect', async () => {
  const image = Buffer.from('encoded image')
  const reply =
    (statusCode: number) =>
    (_url: URL, _options: object, callback: (response: Readable) => void) => {
      callback(Object.assign(Readable.from([image]), { statusCode }))
      return new EventEmitter()
    }
  get.mockImplementationOnce(reply(200)).mockImplementationOnce(reply(302))
  const signal = new AbortController().signal
  await expect(fetchPreviewImage('https://example.com/image.png', signal)).resolves.toEqual(image)
  await expect(fetchPreviewImage('https://example.com/redirect.png', signal)).rejects.toThrow(
    'HTTP 302',
  )
  expect(get).toHaveBeenCalledTimes(2)
})

it('rejects a local address before making a request', async () => {
  get.mockClear()
  await expect(
    fetchPreviewImage('https://127.0.0.1/image.png', new AbortController().signal),
  ).rejects.toThrow('public address')
  expect(get).not.toHaveBeenCalled()
})
