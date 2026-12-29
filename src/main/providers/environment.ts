import { join } from 'node:path'
import {
  ANTHROPIC_AUTH_ENV,
  MODEL_PROVIDER,
  providerCredentialName,
  type CustomModelProvider,
} from '../../shared/model-provider'
import type { ProviderProfileInput } from '../../shared/provider-profiles'

const systemKeys = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'SYSTEMDRIVE',
  'COMSPEC',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOGNAME',
  'USER',
  'USERNAME',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMDATA',
  'ALLUSERSPROFILE',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
])

const reserved =
  /^(?:__|DYLD_|LD_|NODE_|ELECTRON_|BUN_|DENO_|RUST_|GIT_|GH_|GITHUB_|XDG_|BASH_|ZDOTDIR$|ENV$|BASH_ENV$|IFS$|SHELL$|SHELLOPTS$|PROMPT_COMMAND$|CDPATH$|FPATH$|GLOBIGNORE$|MAILPATH$|MALLOC_|OBJC_|CFNETWORK_|PSMODULEPATH$|SSL_|CURL_|REQUESTS_|GRPC_DEFAULT_SSL_ROOTS_FILE_PATH$|AWS_CA_BUNDLE$|.*_PROXY$|PROXY$|OTEL_|OPENSSL_|PYTHON|PERL|RUBY|JAVA_|GOENV$|GODEBUG$|NPM_CONFIG_|PIP_|COMPLUS_|DOTNET_|CORECLR_|COR_)/
const providerKeys =
  /^(?:ANTHROPIC_|CLAUDE|AGENT_PROXY_|CODEX_|OPENAI_|AZURE_|COPILOT_|CURSOR_|GROK_|GEMINI_|GOOGLE_|AGY_|COHORT_)/
const COMPACT_WINDOW = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'
const tuningKeys: Partial<Record<CustomModelProvider['type'], readonly string[]>> = {
  anthropic: ['API_TIMEOUT_MS', 'CLAUDE_CODE_MAX_RETRIES', COMPACT_WINDOW],
}
// At most seven digits, so a token count never becomes a redaction secret that
// would mask ordinary numbers in Agent output.
const tokenCount = /^[1-9]\d{0,6}$/

function matchesEnvironmentName(name: string, expected: string | undefined): boolean {
  return process.platform === 'win32'
    ? name.toUpperCase() === expected?.toUpperCase()
    : name === expected
}

export function inferProviderAuthentication(input: ProviderProfileInput): ProviderProfileInput {
  const { id, provider, environment } = input
  if (id || provider.type !== MODEL_PROVIDER.anthropic || provider.authType || provider.apiKeyEnv)
    return input
  const apiKey = environment.find(
    ({ name }) => name.toUpperCase() === ANTHROPIC_AUTH_ENV['api-key'],
  )
  const token = environment.find(({ name }) => name.toUpperCase() === ANTHROPIC_AUTH_ENV.bearer)
  if (apiKey?.value && token?.value)
    throw new Error(
      'You entered both an API key and a Bearer token. Clear the one you don’t want to use.',
    )
  if (!apiKey?.value && !token?.value)
    throw new Error(
      'Enter an API key or a Bearer token under Environment variables to save this connection.',
    )
  const unused = token?.value ? apiKey : token
  return {
    ...input,
    provider: token?.value ? { ...provider, authType: 'bearer' } : provider,
    environment: unused ? environment.filter((entry) => entry !== unused) : environment,
  }
}

export function validateProviderEnvironment(
  provider: CustomModelProvider,
  values: Readonly<Record<string, string>>,
  requireCredential = true,
): string | undefined {
  if (process.platform !== 'win32' && process.platform !== 'darwin')
    throw new Error('Custom Provider connections are supported on Windows and macOS.')
  const credentialName = providerCredentialName(provider)
  const expected = credentialName?.toUpperCase()
  const credentials = [
    'OPENAI_API_KEY',
    ANTHROPIC_AUTH_ENV['api-key'],
    ANTHROPIC_AUTH_ENV.bearer,
    'GEMINI_API_KEY',
    'CURSOR_API_KEY',
    'COPILOT_GITHUB_TOKEN',
  ]
  let credential: string | undefined
  let size = 0
  const names = new Set<string>()
  for (const [name, value] of Object.entries(values)) {
    const key = name.toUpperCase()
    if (names.has(key))
      throw new Error('Provider environment variable names must be unique, ignoring case.')
    names.add(key)
    const primary = matchesEnvironmentName(name, credentialName)
    if (
      provider.type === MODEL_PROVIDER.anthropic &&
      !provider.apiKeyEnv &&
      key !== expected &&
      (key === ANTHROPIC_AUTH_ENV['api-key'] || key === ANTHROPIC_AUTH_ENV.bearer)
    ) {
      const mode = key === ANTHROPIC_AUTH_ENV.bearer ? 'Bearer token' : 'API key'
      throw new Error(
        `Use only ${credentialName} for this connection. To use ${key} (${mode}), create a new connection.`,
      )
    }
    if (
      systemKeys.has(key) ||
      reserved.test(key) ||
      (providerKeys.test(key) &&
        !(primary && credentials.includes(key)) &&
        !tuningKeys[provider.type]?.includes(key))
    )
      throw new Error(`Environment variable ${name} is reserved for the Provider runtime.`)
    if (key === COMPACT_WINDOW && !tokenCount.test(value))
      throw new Error(`Set ${name} to a whole number of tokens below 10,000,000.`)
    size += Math.max(Buffer.byteLength(`${name}=${value}`), name.length + value.length + 1) + 1
    if (size > 28_000) throw new Error('The Provider environment exceeds the 28 KB size limit.')
    if (primary) credential = value
  }
  if (
    credentialName &&
    ((requireCredential && credential === undefined) ||
      (credential !== undefined && !/^[\u0021-\u007e]+$/.test(credential)))
  )
    throw new Error(`Set a valid ${credentialName} value for this Provider.`)
  if (credential && 'baseUrl' in provider) {
    const url = new URL(provider.baseUrl)
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      throw new Error('Use HTTPS when sending Provider credentials to a remote endpoint.')
  }
  return credential
}

export function providerProcessEnvironment(
  parent: NodeJS.ProcessEnv,
  values: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const child: NodeJS.ProcessEnv = Object.create(null)
  for (const [name, value] of Object.entries(parent)) {
    const key = name.toUpperCase()
    if (systemKeys.has(key) && value !== undefined)
      child[process.platform === 'win32' ? key : name] ??= value
  }
  for (const [name, value] of Object.entries(values))
    child[process.platform === 'win32' ? name.toUpperCase() : name] = value
  return child
}

export function isolatedProviderEnvironment(
  parent: NodeJS.ProcessEnv,
  directory: string,
  values?: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const child = providerProcessEnvironment(parent, values)
  const home = join(directory, 'home')
  const temp = join(directory, 'temp')
  child.HOME = child.USERPROFILE = home
  child.APPDATA = join(home, 'Roaming')
  child.LOCALAPPDATA = join(home, 'Local')
  child.XDG_CONFIG_HOME = join(home, '.config')
  child.XDG_DATA_HOME = join(home, '.local', 'share')
  child.XDG_CACHE_HOME = join(home, '.cache')
  child.XDG_STATE_HOME = join(home, '.local', 'state')
  child.TEMP = child.TMP = child.TMPDIR = temp
  return child
}
