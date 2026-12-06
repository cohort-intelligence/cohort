import { AsyncLocalStorage } from 'node:async_hooks'

const invocationSecrets = new AsyncLocalStorage<readonly string[]>()

const PROVIDER_CREDENTIAL_NAME = /(?:token|secret|password|api_?key|authorization|key|auth)/i

export function providerRedactionSecrets(
  apiKey?: string,
  environment?: Readonly<Record<string, string>>,
): string[] {
  const values = new Set<string>()
  if (apiKey && apiKey.length >= 4) values.add(apiKey)
  for (const [name, value] of Object.entries(environment ?? {})) {
    if (!value) continue
    if (value.length >= 8 || (value.length >= 4 && PROVIDER_CREDENTIAL_NAME.test(name))) {
      values.add(value)
    }
  }
  return [...values].sort((a, b) => b.length - a.length)
}

export function withRedactionSecrets<T>(values: readonly string[], operation: () => T): T {
  return invocationSecrets.run([...(invocationSecrets.getStore() ?? []), ...values], operation)
}

export function bindRedactionSecrets<Args extends unknown[], Result>(
  operation: (...args: Args) => Result,
): (...args: Args) => Result {
  const values = invocationSecrets.getStore() ?? []
  return (...args) => invocationSecrets.run(values, () => operation(...args))
}

function secrets(): string[] {
  const environment = Object.entries(process.env).flatMap(([name, value]) =>
    value && value.length >= 8 && /(?:token|secret|password|api_?key|authorization)/i.test(name)
      ? [value]
      : [],
  )
  return [...environment, ...(invocationSecrets.getStore() ?? [])]
}

function tokenPatterns() {
  return [
    { pattern: /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, continuation: /^[A-Za-z0-9._~+/=-]+/ },
    {
      pattern: /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g,
      continuation: /^[A-Za-z0-9_]+/,
    },
  ]
}

function redact(text: string, values: string[]): string {
  let result = text
  for (const { pattern } of tokenPatterns()) result = result.replace(pattern, '[redacted]')
  for (const value of values) result = result.replaceAll(value, '[redacted]')
  return result
}

export function redactToolText(text: string): string {
  return redact(text, secrets())
}

export class ToolTextRedactor {
  private pending = ''
  private continuation: RegExp | undefined
  private readonly values: string[]
  private readonly overlap: number

  constructor(values: readonly string[] = []) {
    this.values = [...secrets(), ...values]
    this.overlap = Math.max(256, ...this.values.map((value) => value.length + 16))
  }

  append(chunk: string, final = false): string {
    if (this.continuation) {
      const hidden = chunk.match(this.continuation)?.[0].length ?? 0
      if (hidden === chunk.length && !final) return ''
      chunk = chunk.slice(hidden)
      this.continuation = undefined
    }
    const text = this.pending + chunk
    let end = final ? text.length : Math.max(0, text.length - this.overlap)
    if (!final) {
      for (const { pattern, continuation } of tokenPatterns()) {
        for (const match of text.matchAll(pattern)) {
          const start = match.index
          const finish = start + match[0].length
          if (finish === text.length && match[0].length > this.overlap) {
            this.pending = ''
            this.continuation = continuation
            return `${redact(text.slice(0, start), this.values)}[redacted]`
          }
          if (start < end && finish > end) end = start
        }
      }
      for (const value of this.values) {
        let start = text.indexOf(value)
        while (start !== -1) {
          if (start < end && start + value.length > end) end = start
          start = text.indexOf(value, start + value.length)
        }
      }
    }
    if (!final && end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
    this.pending = text.slice(end)
    return redact(text.slice(0, end), this.values)
  }
}
