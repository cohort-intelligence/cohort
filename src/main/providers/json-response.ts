import { readResponseBody } from '../network/response-body'

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

export async function readProviderJson(response: Response, label: string): Promise<unknown> {
  const body = await readResponseBody(response, MAX_RESPONSE_BYTES, {
    empty: `${label} returned an empty response.`,
    tooLarge: `${label} response exceeds 2 MiB.`,
  })
  try {
    return JSON.parse(body.toString('utf8'))
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new Error(`${label} returned invalid JSON.`)
  }
}
