import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

async function productionFiles(directory: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await productionFiles(path)))
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) files.push(path)
  }
  return files
}

describe('Agent SDK import boundaries', () => {
  it('keeps SDK types and implementations inside adapters and backend selection inside the factory', async () => {
    const root = resolve('src/main')
    const adapters = join(root, 'agents/adapters')
    const factory = join(root, 'agents/runtime-factory.ts')
    const violations: string[] = []
    for (const path of await productionFiles(root)) {
      if (path.startsWith(`${adapters}${sep}`)) continue
      const text = await readFile(path, 'utf8')
      const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
      const check = (node: ts.Node): void => {
        if (ts.isStringLiteral(node)) {
          const dependency = node.text
          if (
            /^(@github\/copilot-sdk(?:-[\w-]+)?|@anthropic-ai\/claude-agent-sdk(?:-[\w-]+)?|@openai\/codex(?:-[\w-]+)?)(\/|$)/.test(
              dependency,
            )
          )
            violations.push(`${path}: ${dependency}`)
          if (
            dependency.startsWith('.') &&
            resolve(dirname(path), dependency).startsWith(`${adapters}${sep}`) &&
            path !== factory
          )
            violations.push(`${path}: adapter coupling through ${dependency}`)
        }
        ts.forEachChild(node, check)
      }
      check(source)
    }
    expect(violations).toEqual([])
  })
})
