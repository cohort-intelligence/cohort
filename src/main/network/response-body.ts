import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

export async function readResponseBody(
  response: { body: ReadableStream<Uint8Array> | NodeReadableStream<Uint8Array> | null },
  limit: number,
  errors: { empty: string; tooLarge: string },
): Promise<Buffer> {
  if (!response.body) throw new Error(errors.empty)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) throw new Error(errors.tooLarge)
      chunks.push(chunk.value)
    }
  } finally {
    try {
      await reader.cancel()
    } finally {
      reader.releaseLock()
    }
  }
  return Buffer.concat(chunks)
}
