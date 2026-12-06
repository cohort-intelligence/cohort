export interface ErrorSummary {
  /** One sentence that is safe to show without expanding anything. */
  summary: string
  /** The untouched original, only when the summary does not already contain it. */
  detail: string | null
}

const PLAIN_LIMIT = 180
const GENERIC = 'The operation could not be completed. Open the error details for the reason.'

const STATUS_PATTERNS = [
  /"status(?:Code)?"\s*:\s*"?(\d{3})\b/i,
  /\b(?:status(?:\s*code)?|HTTP(?:\/\d(?:\.\d)?)?)\s*[:=]?\s*(\d{3})\b/i,
  /\b(\d{3})\s+(?:Unauthorized|Forbidden|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?out)\b/i,
]
const TIMEOUT = /\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT)\b/
const UNREACHABLE =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET)\b|\bfetch failed\b|\bsocket hang up\b/i

function httpStatus(text: string): number | null {
  for (const pattern of STATUS_PATTERNS) {
    const status = Number(pattern.exec(text)?.[1])
    if (status >= 400 && status <= 599) return status
  }
  return null
}

function knownCause(text: string): string | null {
  const status = httpStatus(text)
  if (status === 401)
    return 'The provider did not accept this sign-in (HTTP 401). Sign in again, then retry.'
  if (status === 403)
    return 'This account is not authorized to use this provider or feature (HTTP 403). Check the subscription or sign in with another account.'
  if (status === 429)
    return 'The provider is limiting requests or the quota is used up (HTTP 429). Wait, then retry.'
  if (status !== null && status >= 500)
    return `The provider service is temporarily unavailable (HTTP ${status}). Retry later.`
  if (TIMEOUT.test(text))
    return 'The provider did not respond in time. Check the network or proxy, then retry.'
  if (UNREACHABLE.test(text))
    return 'The provider could not be reached. Check the network or proxy, then retry.'
  return null
}

/**
 * Turns a raw failure into one readable sentence, keeping the original for an
 * expandable detail view. Short human-written messages pass through unchanged.
 */
export function summarizeError(raw: string, options: { fallback?: string } = {}): ErrorSummary {
  const compact = raw.replace(/\s+/g, ' ').trim()
  const structured = /^[{[]/.test(compact) || /[{[]\s*"/.test(compact)
  if (compact.length <= PLAIN_LIMIT && !structured) return { summary: raw, detail: null }
  return { summary: knownCause(compact) ?? options.fallback ?? GENERIC, detail: raw }
}
