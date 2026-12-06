import { errorMessage } from '../../shared/contracts'

export function pluginError(
  error: unknown,
  credentials: readonly Record<string, string>[],
): string {
  let message = errorMessage(error)
  for (const values of credentials)
    for (const secret of Object.values(values))
      if (secret) message = message.replaceAll(secret, '[redacted]')
  return message
}
