import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { z } from 'zod'

const packageSchema = z.object({
  name: z.string(),
  version: z.string(),
  license: z.string().optional(),
})
const lockSchema = z.object({
  packages: z.record(z.string(), z.object({ dev: z.boolean().optional() }).passthrough()),
})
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

async function licenses(directory: string, recursive = false): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isFile() && /^(licen[sc]e|notice|copyright)([._-]|$)/i.test(entry.name)) {
      result.push(path)
    } else if (recursive && entry.isDirectory()) {
      result.push(...(await licenses(path, true)))
    }
  }
  return result.sort()
}

const root = resolve('.')
const lock = lockSchema.parse(JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')))
const sections: string[] = [
  'Cohort - third-party runtime notices',
  'Generated from installed production packages. Platform packages not installed on this host are not listed.',
  'Keep the licenses distributed inside runtime packages and Electron alongside this file. This inventory is not a substitute for a platform-specific redistribution review.',
  '\nBuilt-in marks identify third-party tools and services and do not imply endorsement.',
  'Codex icon: OpenAI. Source: https://marketplace.visualstudio.com/items?itemName=openai.chatgpt',
  'Claude Code icon: Anthropic. Source: https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code',
  'Gemini is a trademark of Google LLC. Icon source: https://www.gstatic.com/lamda/images/gemini_sparkle_4g_512_lt_f94943af3be039176192d.png',
]
for (const notice of upstreamNotices) {
  sections.push(
    `\n${notice.name}@${notice.version}\nSource: ${notice.source}\n\nMIT License\n\n${notice.copyright}\n\n${mitBody}`,
  )
}
let count = 0
for (const [path, metadata] of Object.entries(lock.packages).sort(([left], [right]) =>
  left.localeCompare(right),
)) {
  if (!path || metadata.dev) continue
  const directory = join(root, path)
  let content: string
  try {
    content = await readFile(join(directory, 'package.json'), 'utf8')
  } catch (error) {
    if (missing(error)) continue
    throw error
  }
  const pkg = packageSchema.parse(JSON.parse(content))
  const recursive = /^@github\/copilot-sdk-/.test(pkg.name)
  const files = await licenses(directory, recursive)
  sections.push(
    `\n${'='.repeat(72)}\n${pkg.name}@${pkg.version}\nDeclared license: ${pkg.license ?? '(not declared)'}`,
  )
  for (const file of files) {
    if ((await stat(file)).size > 4_000_000)
      throw new Error(`License exceeds the notice size limit: ${file}`)
    sections.push(`\n${basename(file)}\n${await readFile(file, 'utf8')}`)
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
  count++
}
const electron = join(root, 'node_modules', 'electron', 'LICENSE')
sections.push(`\n${'='.repeat(72)}\nElectron\n\n${await readFile(electron, 'utf8')}`)
await writeFile(
  join(root, 'THIRD_PARTY_NOTICES.txt'),
  sections.join('\n').replace(/\r\n/g, '\n').trimEnd() + '\n',
  'utf8',
)
console.log(`Generated runtime notices for ${count} installed production packages and Electron.`)
