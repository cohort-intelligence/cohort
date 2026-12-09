import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { generateNotices, isDirectExecution } from '../../scripts/generate-notices'
import { temporaryDirectory } from '../support/project'

async function writeFiles(directory: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const file = join(directory, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}

async function fixture(packages: Record<string, unknown>): Promise<string> {
  const root = await temporaryDirectory()
  await writeFiles(root, {
    'package-lock.json': JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { name: 'fixture', version: '1.0.0' }, ...packages },
    }),
    'node_modules/electron/LICENSE': 'Fixture Electron license\r\n\r\n',
  })
  return root
}

function install(
  root: string,
  lockPath: string,
  name: string,
  files: Record<string, string> = {},
): Promise<void> {
  return writeFiles(join(root, lockPath), {
    'package.json': JSON.stringify({ name, version: '1.0.0', license: 'MIT' }),
    ...files,
  })
}

it('matches Windows entry path casing differences without matching another script', () => {
  const moduleUrl = 'file:///D:/__cohort_notices_fixture__/Generate-Notices.ts'
  const argvPath = fileURLToPath(moduleUrl.toLowerCase())
  const otherPath = fileURLToPath(new URL('other.ts', moduleUrl))

  expect(isDirectExecution(argvPath, moduleUrl, 'win32')).toBe(true)
  expect(isDirectExecution(otherPath, moduleUrl, 'win32')).toBe(false)
  expect(isDirectExecution(argvPath, moduleUrl, 'linux')).toBe(false)
})

it('produces identical notices for macOS arm64 and Windows x64 installs', async () => {
  const portablePath = 'node_modules/portable'
  const macPath = 'node_modules/@openai/codex-darwin-arm64'
  const windowsPath = 'node_modules/@openai/codex-win32-x64'
  const packages = {
    [portablePath]: { version: '1.0.0' },
    [macPath]: {
      name: '@openai/codex',
      version: '1.0.0-darwin-arm64',
      license: 'Apache-2.0',
      optional: true,
      os: ['darwin'],
      cpu: ['arm64'],
    },
    [windowsPath]: {
      name: '@openai/codex',
      version: '1.0.0-win32-x64',
      license: 'Apache-2.0',
      optional: true,
      os: ['win32'],
      cpu: ['x64'],
    },
    [`${portablePath}/node_modules/@fixture/native`]: {
      version: '2.0.0',
      optional: true,
      libc: ['musl', 'glibc'],
    },
    'node_modules/development-only': { dev: true },
  }
  const [mac, windows] = await Promise.all([fixture(packages), fixture(packages)])
  await Promise.all([
    install(mac, portablePath, 'portable', { LICENSE: 'Fixture portable license\n' }),
    install(windows, portablePath, 'portable', { LICENSE: 'Fixture portable license\r\n' }),
    install(mac, macPath, '@openai/codex', {
      LICENSE: 'Fixture macOS license',
      NOTICE: 'Fixture macOS notice',
    }),
    install(windows, windowsPath, '@openai/codex', { LICENSE: 'Fixture Windows license' }),
  ])

  const [macNotices, windowsNotices] = await Promise.all([
    generateNotices(mac),
    generateNotices(windows),
  ])
  expect(macNotices).toEqual(windowsNotices)
  expect(macNotices.text).toContain(
    '@openai/codex@1.0.0-darwin-arm64\nDeclared license: Apache-2.0\nTarget platform: os=darwin; cpu=arm64\nPlatform-specific runtime package files and bundled notices are retained inside the distributed platform build.',
  )
  expect(macNotices.text).toContain(
    '@openai/codex@1.0.0-win32-x64\nDeclared license: Apache-2.0\nTarget platform: os=win32; cpu=x64',
  )
  expect(macNotices.text).toContain(
    '@fixture/native@2.0.0\nDeclared license: (not declared)\nTarget platform: libc=glibc, musl',
  )
  expect(macNotices.text).toContain(
    'portable@1.0.0\nDeclared license: MIT\n\nLICENSE\nFixture portable license',
  )
  expect(macNotices.text).not.toMatch(/Fixture (?:macOS|Windows)|\r/)
  expect(macNotices.text.endsWith('Fixture Electron license\n')).toBe(true)
})

it('sorts package paths and POSIX-relative license paths by UTF-16 code units', async () => {
  const copilot = 'node_modules/@github/copilot-sdk-portable'
  const root = await fixture({
    'node_modules/alpha': { version: '1.0.0' },
    'node_modules/Zebra': { version: '1.0.0' },
    [copilot]: { version: '1.0.0' },
  })
  await Promise.all([
    install(root, 'node_modules/alpha', 'alpha'),
    install(root, 'node_modules/Zebra', 'Zebra'),
    install(root, copilot, '@github/copilot-sdk-portable', {
      'license-a': 'Fixture license lowercase',
      'LICENSEA/NOTICE': 'Fixture license later directory',
      'LICENSE/NOTICE': 'Fixture license earlier directory',
      'LICENSE-Z': 'Fixture license uppercase',
    }),
  ])

  const { text } = await generateNotices(root)
  expect([...text.matchAll(/^={72}\n(.+)$/gm)].map(([, heading]) => heading)).toEqual([
    '@github/copilot-sdk-portable@1.0.0',
    'Zebra@1.0.0',
    'alpha@1.0.0',
    'Electron',
  ])
  expect(text.match(/^Fixture license .+$/gm)).toEqual([
    'Fixture license uppercase',
    'Fixture license earlier directory',
    'Fixture license later directory',
    'Fixture license lowercase',
  ])
})

it('falls back to lockfile metadata only when an unrestricted optional package is missing', async () => {
  const path = 'node_modules/optional'
  const root = await fixture({
    [path]: { version: '1.0.0', optional: true, os: [], cpu: [], libc: [] },
  })

  const missing = await generateNotices(root)
  expect(missing.text).toContain(
    'optional@1.0.0\nDeclared license: (not declared)\nOptional package is not installed;',
  )
  expect(missing.text).not.toContain('Target platform:')

  await install(root, path, 'optional', { LICENSE: 'Fixture installed optional license' })
  const installed = await generateNotices(root)
  expect(installed.text).toContain('Fixture installed optional license')
  expect(installed.text).not.toContain('Optional package is not installed;')
})

it('reports a missing required production package with installation instructions', async () => {
  const root = await fixture({ 'node_modules/required': { version: '1.0.0' } })

  await expect(generateNotices(root)).rejects.toThrow(
    'Missing required production package "node_modules/required" (package.json). Run npm ci before generating notices.',
  )
})

it('rejects a constrained lockfile entry with no version', async () => {
  const root = await fixture({ 'node_modules/native': { cpu: ['arm64'] } })

  await expect(generateNotices(root)).rejects.toThrow(
    'Missing version for production package "node_modules/native" in package-lock.json.',
  )
})
