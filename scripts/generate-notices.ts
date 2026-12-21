import { realpathSync } from 'node:fs'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const packageSchema = z.object({
  name: z.string(),
  version: z.string(),
  license: z.string().optional(),
})
const lockPackageSchema = z.object({
  dev: z.boolean().optional(),
  name: z.string().optional(),
  version: z.string().optional(),
  license: z.string().optional(),
  optional: z.boolean().optional(),
  os: z.array(z.string()).optional(),
  cpu: z.array(z.string()).optional(),
  libc: z.array(z.string()).optional(),
})
const lockSchema = z.object({
  packages: z.record(z.string(), lockPackageSchema),
})
type LockPackage = z.infer<typeof lockPackageSchema>

const sectionRule = '='.repeat(72)
const header = [
  'cohort - third-party runtime notices',
  'Generated from package-lock.json and installed cross-platform production packages.',
  'Platform-specific packages and missing optional packages are listed from lockfile metadata.',
  'Keep the licenses distributed inside runtime packages and Electron alongside this file. This inventory is not a substitute for a platform-specific redistribution review.',
  '\nBuilt-in marks identify third-party tools and services and do not imply endorsement.',
  'Codex icon: OpenAI. Source: https://marketplace.visualstudio.com/items?itemName=openai.chatgpt',
  'Claude Code icon: Anthropic. Source: https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code',
  'Gemini is a trademark of Google LLC. Icon source: https://www.gstatic.com/lamda/images/gemini_sparkle_4g_512_lt_f94943af3be039176192d.png',
]
const mitBody = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`
const upstreamNotices = [
  {
    name: '@github/copilot-sdk',
    version: '1.0.29',
    source: 'https://github.com/github/copilot-sdk/blob/v1.0.29/LICENSE',
    copyright: 'Copyright GitHub, Inc.',
  },
  {
    name: '@primer/octicons (GitHub Copilot icon)',
    version: 'e6626e159c4ba786d512e252182b62617014c752',
    source:
      'https://github.com/primer/octicons/blob/e6626e159c4ba786d512e252182b62617014c752/icons/copilot-24.svg',
    copyright: 'Copyright (c) 2026 GitHub Inc.',
  },
  {
    name: '@primer/octicons (GitHub mark)',
    version: 'e6626e159c4ba786d512e252182b62617014c752',
    source:
      'https://github.com/primer/octicons/blob/e6626e159c4ba786d512e252182b62617014c752/icons/mark-github-16.svg',
    copyright: 'Copyright (c) 2026 GitHub Inc.',
  },
  {
    name: '@lobehub/icons-static-svg (Cursor icon)',
    version: '1.107.0',
    source: 'https://www.npmjs.com/package/@lobehub/icons-static-svg/v/1.107.0',
    copyright: 'Copyright (c) 2023 LobeHub',
  },
  {
    name: '@lobehub/icons-static-svg (vendor quick-fill icons: zhipu, deepseek, minimax, kimi, bailian, ollama)',
    version: '5034719d101444e1e5931831bdc1a858c9111f8a',
    source:
      'https://github.com/lobehub/lobe-icons/tree/5034719d101444e1e5931831bdc1a858c9111f8a/packages/static-svg/icons',
    copyright: 'Copyright (c) 2023 LobeHub',
  },
]

function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function platformTarget(metadata: LockPackage): string | undefined {
  const constraints = (['os', 'cpu', 'libc'] as const).flatMap((field) => {
    const values = metadata[field]
    return values?.length ? [`${field}=${[...values].sort(compareCodeUnits).join(', ')}`] : []
  })
  return constraints.length ? constraints.join('; ') : undefined
}

function packageNameFromLockPath(lockPath: string): string {
  const segments = lockPath.split('/')
  return segments.slice(segments.lastIndexOf('node_modules') + 1).join('/')
}

function packageHeading({ name, version, license }: z.infer<typeof packageSchema>): string {
  return `\n${sectionRule}\n${name}@${version}\nDeclared license: ${license ?? '(not declared)'}`
}

function lockfilePackageHeading(lockPath: string, metadata: LockPackage): string {
  if (!metadata.version)
    throw new Error(`Missing version for production package "${lockPath}" in package-lock.json.`)
  return packageHeading({
    name: metadata.name ?? packageNameFromLockPath(lockPath),
    version: metadata.version,
    license: metadata.license,
  })
}

async function licensePaths(directory: string, recursive: boolean, prefix = ''): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isFile() && /^(licen[sc]e|notice|copyright)([._-]|$)/i.test(entry.name)) {
      result.push(path)
    } else if (recursive && entry.isDirectory()) {
      result.push(...(await licensePaths(join(directory, entry.name), true, path)))
    }
  }
  return result
}

async function installedNotices(directory: string, content: string): Promise<string[]> {
  const pkg = packageSchema.parse(JSON.parse(content))
  const recursive = /^@github\/copilot-sdk-/.test(pkg.name)
  const files = (await licensePaths(directory, recursive)).sort(compareCodeUnits)
  const sections = [packageHeading(pkg)]
  for (const path of files) {
    const file = join(directory, path)
    if ((await stat(file)).size > 4_000_000)
      throw new Error(`License exceeds the notice size limit: ${file}`)
    sections.push(`\n${posix.basename(path)}\n${await readFile(file, 'utf8')}`)
  }
  if (
    !files.length &&
    !upstreamNotices.some(
      (notice) => notice.name === pkg.name || pkg.name.startsWith(`${notice.name}-`),
    )
  ) {
    sections.push(
      'No standalone notice was included in this installed package; retain its original package and upstream license metadata.',
    )
  }
  return sections
}

export async function generateNotices(root: string) {
  const lock = lockSchema.parse(JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')))
  const packages = Object.entries(lock.packages)
    .filter(([lockPath, metadata]) => lockPath && !metadata.dev)
    .sort(([left], [right]) => compareCodeUnits(left, right))
  const sections = [...header]
  for (const notice of upstreamNotices) {
    sections.push(
      `\n${notice.name}@${notice.version}\nSource: ${notice.source}\n\nMIT License\n\n${notice.copyright}\n\n${mitBody}`,
    )
  }
  let installedPackageCount = 0
  for (const [lockPath, metadata] of packages) {
    const target = platformTarget(metadata)
    if (target) {
      sections.push(
        lockfilePackageHeading(lockPath, metadata),
        `Target platform: ${target}`,
        'Platform-specific runtime package files and bundled notices are retained inside the distributed platform build.',
      )
      continue
    }

    const directory = join(root, lockPath)
    let content: string
    try {
      content = await readFile(join(directory, 'package.json'), 'utf8')
    } catch (error) {
      if (!missing(error)) throw error
      if (!metadata.optional)
        throw new Error(
          `Missing required production package "${lockPath}" (package.json). Run npm ci before generating notices.`,
          { cause: error },
        )
      sections.push(
        lockfilePackageHeading(lockPath, metadata),
        'Optional package is not installed; retain its bundled notices if distributed.',
      )
      continue
    }
    sections.push(...(await installedNotices(directory, content)))
    installedPackageCount++
  }
  const electron = join(root, 'node_modules', 'electron', 'LICENSE')
  sections.push(`\n${sectionRule}\nElectron\n\n${await readFile(electron, 'utf8')}`)
  return {
    text: sections.join('\n').replace(/\r\n/g, '\n').trimEnd() + '\n',
    installedPackageCount,
    lockfilePackageCount: packages.length - installedPackageCount,
  }
}

function realPathOrResolve(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

export function isDirectExecution(
  argvPath = process.argv[1],
  moduleUrl = import.meta.url,
  platform = process.platform,
): boolean {
  if (!argvPath) return false
  const entryPath = realPathOrResolve(argvPath)
  const modulePath = realPathOrResolve(fileURLToPath(moduleUrl))
  return platform === 'win32'
    ? entryPath.toLowerCase() === modulePath.toLowerCase()
    : entryPath === modulePath
}

if (isDirectExecution()) {
  const root = resolve('.')
  const { text, installedPackageCount, lockfilePackageCount } = await generateNotices(root)
  await writeFile(join(root, 'THIRD_PARTY_NOTICES.txt'), text, 'utf8')
  console.log(
    `Generated runtime notices for ${installedPackageCount} installed production packages, ${lockfilePackageCount} production packages from package-lock.json, and Electron.`,
  )
}
