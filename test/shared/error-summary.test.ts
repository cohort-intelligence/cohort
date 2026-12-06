import { describe, expect, it } from 'vitest'
import { summarizeError } from '../../src/shared/error-summary'

// The shape the Copilot SDK reports for a rejected catalogue request, with synthetic headers.
const copilotForbidden =
  'Request models.list failed with message: GenericFailure, ' +
  JSON.stringify({
    kind: 'http',
    status: 403,
    statusText: 'Forbidden',
    body: 'unauthorized: not authorized to use this Copilot feature\n',
    hasRequestId: true,
    headers: [
      ['content-type', 'text/plain; charset=utf-8'],
      ['x-github-request-id', 'FIXTURE:0000:000000:000000:00000000'],
      ['strict-transport-security', 'max-age=31536000'],
    ],
  })

describe('error summaries', () => {
  it.each([
    'Check the native Claude Code sign-in.',
    'CODEX_HOME must be a non-empty directory for the native Codex account.',
    'The Google Gemini account has reached its quota or rate limit.',
    'First line of a short message.\nSecond line stays where it was.',
  ])('passes a short human-written message through unchanged: %j', (message) => {
    expect(summarizeError(message)).toEqual({ summary: message, detail: null })
  })

  it('explains a rejected Copilot catalogue request and keeps the original for details', () => {
    const { summary, detail } = summarizeError(copilotForbidden)
    expect(summary).toBe(
      'This account is not authorized to use this provider or feature (HTTP 403). Check the subscription or sign in with another account.',
    )
    expect(summary).not.toContain('{')
    expect(detail).toBe(copilotForbidden)
  })

  it.each([
    [
      '{"error":{"message":"Invalid API key"},"status":401}',
      /did not accept this sign-in \(HTTP 401\)/,
    ],
    [
      '{"status":"429","message":"slow down"}',
      /limiting requests or the quota is used up \(HTTP 429\)/,
    ],
    [
      `Provider request failed with status code 429: ${'retry later. '.repeat(20)}`,
      /limiting requests or the quota is used up \(HTTP 429\)/,
    ],
    [
      `upstream said 503 Service Unavailable ${'.'.repeat(200)}`,
      /temporarily unavailable \(HTTP 503\)/,
    ],
    ['{"kind":"http","statusCode":502,"body":""}', /temporarily unavailable \(HTTP 502\)/],
    [
      '{"cause":{"code":"ECONNREFUSED","address":"127.0.0.1","port":7897},"message":"fetch failed"}',
      /could not be reached\. Check the network or proxy/,
    ],
    [
      `getaddrinfo ENOTFOUND api.example.invalid ${'at connect (node:net) '.repeat(12)}`,
      /could not be reached\. Check the network or proxy/,
    ],
    [
      '{"cause":{"code":"UND_ERR_CONNECT_TIMEOUT"},"message":"fetch failed"}',
      /did not respond in time\. Check the network or proxy/,
    ],
  ])('recognizes the cause in %j', (message, expected) => {
    const { summary, detail } = summarizeError(message)
    expect(summary).toMatch(expected)
    expect(detail).toBe(message)
  })

  it('does not read unrelated numbers or successful statuses as a provider failure', () => {
    for (const message of [
      '{"status":200,"items":403}',
      '{"line":429,"column":503,"message":"Unexpected token"}',
      `Read 500 files and 403 folders. ${'Nothing else happened. '.repeat(10)}`,
    ])
      expect(summarizeError(message).summary).toBe(
        'The operation could not be completed. Open the error details for the reason.',
      )
  })

  it('falls back to the caller sentence for unrecognized structured or long failures', () => {
    const issues = JSON.stringify([{ code: 'invalid_value', path: ['connection'], message: 'x' }])
    expect(summarizeError(issues, { fallback: 'Copilot could not connect.' })).toEqual({
      summary: 'Copilot could not connect.',
      detail: issues,
    })
    const long = 'A long explanation without any known cause. '.repeat(8)
    expect(summarizeError(long)).toEqual({
      summary: 'The operation could not be completed. Open the error details for the reason.',
      detail: long,
    })
    expect(summarizeError('Request failed: {"reason":"unknown"}').detail).toBe(
      'Request failed: {"reason":"unknown"}',
    )
  })

  it('prefers a recognized cause over the caller fallback', () => {
    expect(
      summarizeError(copilotForbidden, { fallback: 'Copilot could not connect.' }).summary,
    ).toContain('HTTP 403')
  })
})
