import type { ProviderConfig } from '@github/copilot-sdk'
import type { DirectModelProvider, ModelProvider } from '../../../../shared/model-provider'
import { MODEL_PROVIDER, isNativeAccountProvider } from '../../../../shared/model-provider'
import { join } from 'node:path'

export const COPILOT_BYOK_ENV = 'COHORT_PROVIDER_API_KEY'

function environmentKeyCommand(): string {
  if (process.platform !== 'win32') return `/usr/bin/printenv ${COPILOT_BYOK_ENV}`
  const root = process.env.SystemRoot
  if (!root || !/^[a-z]:\\[^"%\r\n]+$/i.test(root))
    throw new Error('Windows SystemRoot is required to read Copilot endpoint credentials.')
  const shell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // Neither the user-selected variable name nor the value is shell code.
  const script = `[Console]::Write([Environment]::GetEnvironmentVariable('${COPILOT_BYOK_ENV}'))`
  return `"${shell}" -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`
}

export function copilotProvider(
  provider: ModelProvider | DirectModelProvider | undefined,
  credential?: string,
): ProviderConfig | undefined {
  if (
    !provider ||
    provider.type === MODEL_PROVIDER.copilot ||
    provider.type === MODEL_PROVIDER.copilotToken
  )
    return undefined
  if (provider.type === MODEL_PROVIDER.profile)
    throw new Error('Resolve the Provider profile before starting Copilot.')
  if (isNativeAccountProvider(provider))
    throw new Error('This native account requires its own runtime.')
  if (provider.type !== MODEL_PROVIDER.openai || provider.wireApi !== 'completions')
    throw new Error('Copilot requires its own account or an OpenAI Chat Completions connection.')
  const apiKey = credential
  if (provider.apiKeyEnv && !apiKey?.trim())
    throw new Error(`The model Provider requires environment variable ${provider.apiKeyEnv}.`)
  return {
    type: provider.type,
    baseUrl: provider.baseUrl,
    wireApi: provider.wireApi,
    ...(apiKey ? { apiKeyCommand: environmentKeyCommand() } : {}),
  }
}
