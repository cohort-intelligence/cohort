import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../../support/project'
import { isToolResult, type ToolResult } from '../../../../src/main/tools/interfaces'
import { invocation, toolFixture } from '../test-support'
import { shellTool } from '../../../../src/main/tools/providers/shell'

const command = (source: string) => `"${process.execPath}" -e "${source}"`
const text = (result: ToolResult) =>
  result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')

describe('Managed Shell execution', () => {
  it('honors explicit cross-directory cwd and makes command failures model-readable', async () => {
    const { runtime, context } = await toolFixture()
    const outside = await temporaryDirectory()
    const managed = runtime.wrap(shellTool(), context)!
    const success = await managed.handler!(
      { command: command('process.stdout.write(process.cwd())'), cwd: outside },
      invocation('shell'),
    )
    if (!isToolResult(success)) throw new Error('Expected managed shell output.')
    expect(text(success)).toContain(outside)
    const failure = await managed.handler!(
      { command: command("process.stderr.write('intentional failure');process.exit(7)") },
      invocation('shell'),
    )
    expect(failure).toMatchObject({ status: 'error', structuredContent: { exitCode: 7 } })
    expect(context.ask).toHaveBeenCalledOnce()
    const invalid = await managed.handler!({}, invocation('shell'))
    expect(invalid).toMatchObject({ status: 'error' })
  })

  it('pages oversized output, records nonzero status and reports explicit timeout diagnostics', async () => {
    const { runtime, context, results } = await toolFixture()
    const managed = runtime.wrap(shellTool(), context)!
    const value = await managed.handler!(
      { command: command("process.stdout.write('page '.repeat(600));process.exit(2)") },
      invocation('shell'),
    )
    if (!isToolResult(value)) throw new Error('Expected managed shell output.')
    expect(value.status).toBe('error')
    expect(value.page).toMatchObject({ page: 1, nextPage: 2 })
    const page = await results.page(context.sessionId, value.page!.resultId, 2)
    expect(text(page)).toContain('page ')
    const timeout = await managed.handler!(
      { command: command('setInterval(() => {}, 1000)'), timeoutMs: 100 },
      invocation('shell'),
    )
    expect(timeout).toMatchObject({
      status: 'error',
      structuredContent: { message: 'Command exceeded its time limit.' },
    })
  })

  it('cancels the owned command and its descendants before settling the tool invocation', async () => {
    const { runtime, context, controller, root } = await toolFixture()
    const marker = join(root, 'child-pid.txt')
    const managed = runtime.wrap(shellTool(), context)!
    const pending = Promise.resolve(
      managed.handler!(
        {
          command: command(
            "require('node:fs').writeFileSync('child-pid.txt', String(process.pid));setInterval(() => {}, 1000)",
          ),
        },
        invocation('shell'),
      ),
    )
    const rejected = expect(pending).rejects.toThrow('Stopped by the user')
    try {
      await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toMatch(/^\d+$/))
      const pid = Number(await readFile(marker, 'utf8'))
      controller.abort()
      await rejected
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
    } finally {
      controller.abort()
      await pending.catch(() => {})
    }
  })
})
