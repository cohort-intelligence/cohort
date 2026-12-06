import { readFile, readdir } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

async function sourceFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name)
      return entry.isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(entry.name) ? [path] : []
    }),
  )
  return files.flat()
}

function moduleDependencies(source: ts.SourceFile): { value: string; staticValue: boolean }[] {
  const dependencies: { value: string; staticValue: boolean }[] = []
  for (const statement of source.statements) {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      let staticValue: boolean
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause
        staticValue =
          !clause ||
          (!clause.isTypeOnly &&
            (Boolean(clause.name) ||
              !clause.namedBindings ||
              ts.isNamespaceImport(clause.namedBindings) ||
              clause.namedBindings.elements.some((element) => !element.isTypeOnly)))
      } else {
        staticValue =
          !statement.isTypeOnly &&
          (!statement.exportClause ||
            !ts.isNamedExports(statement.exportClause) ||
            statement.exportClause.elements.some((element) => !element.isTypeOnly))
      }
      dependencies.push({ value: statement.moduleSpecifier.text, staticValue })
    }
  }
  const visit = (node: ts.Node): void => {
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    )
      dependencies.push({ value: node.argument.literal.text, staticValue: false })
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0]!)
    )
      dependencies.push({ value: node.arguments[0]!.text, staticValue: false })
    ts.forEachChild(node, visit)
  }
  visit(source)
  return dependencies
}

describe('Project structure', () => {
  it('keeps test fixtures out of production and preserves layer boundaries and an acyclic value-import graph', async () => {
    const root = resolve('src')
    const paths = await sourceFiles(root)
    const files = new Set(paths)
    const graph = new Map<string, string[]>()
    const violations: string[] = []
    const scripts = await sourceFiles(resolve('scripts'))
    expect(
      [...paths, ...scripts].filter((path) =>
        /(?:\.test\.|\.desktop\.spec\.|test-support\.ts$|[\\/](?:test|tests|__tests__)[\\/])/.test(
          path,
        ),
      ),
    ).toEqual([])
    for (const path of paths) {
      const text = await readFile(path, 'utf8')
      const source = ts.createSourceFile(
        path,
        text,
        ts.ScriptTarget.Latest,
        true,
        extname(path) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      )
      const layer = relative(root, path).split(/[\\/]/)[0]!
      const edges: string[] = []
      for (const dependency of moduleDependencies(source)) {
        if (!dependency.value.startsWith('.')) continue
        const target = resolve(dirname(path), dependency.value)
        const targetLayer = relative(root, target).split(/[\\/]/)[0]!
        if (relative(resolve('test'), target).match(/^\.\.(?:[\\/]|$)/) === null)
          violations.push(`${relative(root, path)} imports a test fixture: ${dependency.value}`)
        if (
          ['main', 'preload', 'renderer', 'shared'].includes(layer) &&
          ['main', 'preload', 'renderer', 'shared'].includes(targetLayer) &&
          targetLayer !== layer &&
          targetLayer !== 'shared'
        )
          violations.push(`${layer} imports ${targetLayer}: ${relative(root, path)}`)
        const resolved = [
          target,
          `${target}.ts`,
          `${target}.tsx`,
          join(target, 'index.ts'),
          join(target, 'index.tsx'),
        ].find((candidate) => files.has(candidate))
        if (dependency.staticValue && resolved) edges.push(resolved)
      }
      graph.set(path, edges)
    }
    expect(violations).toEqual([])
    const visited = new Set<string>()
    const active = new Set<string>()
    const trace: string[] = []
    const cycles: string[] = []
    const visit = (path: string): void => {
      if (active.has(path)) {
        cycles.push(
          [...trace.slice(trace.indexOf(path)), path]
            .map((item) => relative(root, item))
            .join(' -> '),
        )
        return
      }
      if (visited.has(path)) return
      active.add(path)
      trace.push(path)
      for (const dependency of graph.get(path) ?? []) visit(dependency)
      trace.pop()
      active.delete(path)
      visited.add(path)
    }
    for (const path of paths) visit(path)
    expect(cycles).toEqual([])
  })

  it('keeps every import declaration ahead of other top-level statements', async () => {
    // The development server evaluates a late import where it is written, so
    // bindings used above it fail at startup even though production bundles work.
    const root = resolve('src')
    const violations: string[] = []
    for (const path of await sourceFiles(root)) {
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        extname(path) === '.tsx' ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      )
      let importsEnded = false
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement)) importsEnded = true
        else if (importsEnded) {
          const { line } = source.getLineAndCharacterOfPosition(statement.getStart(source))
          violations.push(`${relative(root, path).replaceAll('\\', '/')}:${line + 1}`)
        }
      }
    }
    expect(violations).toEqual([])
  })
})
