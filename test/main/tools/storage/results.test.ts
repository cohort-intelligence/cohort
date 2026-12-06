import { cp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { temporaryDirectory } from '../../../support/project'
import { StoragePaths, toolSessionId } from '../../../../src/main/storage/paths'
import { ToolResultStore } from '../../../../src/main/tools/storage/results'
import { ToolGrantStore } from '../../../../src/main/tools/storage/grants'

const session = toolSessionId('project', 'session')
const anotherSession = toolSessionId('project', 'another-session')

async function setup() {
  const root = await temporaryDirectory()
  const store = new ToolResultStore(new StoragePaths(root), {
    pageCharacters: 12,
    resultBytes: 1_024,
    sessionBytes: 2_048,
  })
  return { root, store }
}

describe('Conversation-scoped tool output storage', () => {
  it('uses the exact production paging threshold and enforces the configured per-result cap', async () => {
    const paths = new StoragePaths(await temporaryDirectory())
    const store = new ToolResultStore(paths)
    expect(store.limits).toEqual({
      pageCharacters: 12_000,
      resultBytes: 16 * 1024 * 1024,
      sessionBytes: 256 * 1024 * 1024,
    })
    const inline = store.output(session, 'tool')
    await inline.append('a'.repeat(12_000))
    expect((await inline.finish('success')).page).toBeUndefined()
    const paged = store.output(session, 'tool')
    await paged.append('a'.repeat(12_001))
    const first = await paged.finish('success')
    expect(first.page).toMatchObject({ page: 1, totalPages: 2, nextPage: 2 })
    expect(first.content).toEqual([{ type: 'text', text: 'a'.repeat(12_000) }])
    expect((await store.page(session, first.page!.resultId, 2)).content).toEqual([
      { type: 'text', text: 'a' },
    ])
    const oversized = store.output(session, 'tool')
    await expect(oversized.append('x'.repeat(16 * 1024 * 1024 + 1))).rejects.toThrow('size limit')
    await oversized.discard()
  })

  it('keeps small output inline and spills Unicode text into deterministic, lossless pages', async () => {
    const { store } = await setup()
    const small = store.output(session, 'tool')
    await small.append('small')
    expect(await small.finish('success')).toEqual({
      type: 'tool_result',
      status: 'success',
      content: [{ type: 'text', text: 'small' }],
    })
    const text = 'alpha 😀 中文 repeated '.repeat(8)
    const output = store.output(session, 'tool')
    await output.append(text.slice(0, 17))
    await output.append(text.slice(17))
    const first = await output.finish('error')
    expect(first.status).toBe('error')
    expect(first.page).toMatchObject({ page: 1, nextPage: 2, truncated: false })
    let reconstructed = ''
    for (let page = 1; page <= first.page!.totalPages; page++) {
      const result = await store.page(session, first.page!.resultId, page)
      expect(result.page).toMatchObject({
        page,
        nextPage: page < first.page!.totalPages ? page + 1 : null,
      })
      reconstructed += result.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('')
    }
    expect(reconstructed).toBe(text)
    await expect(store.page(anotherSession, first.page!.resultId, 1)).rejects.toThrow('unavailable')
    await expect(store.page(session, '../unsafe', 1)).rejects.toThrow('Invalid tool result ID')
    await expect(store.page(session, first.page!.resultId, 0)).rejects.toThrow('Page must be')
    await expect(
      store.page(session, first.page!.resultId, first.page!.totalPages + 1),
    ).rejects.toThrow('Page must be')
  })

  it('reads the same references after migrating the data root', async () => {
    const { root, store } = await setup()
    const output = store.output(session, 'tool')
    await output.append('relocatable text '.repeat(4))
    const first = await output.finish('success')
    const grants = new ToolGrantStore(store.paths)
    await grants.approve(session, 'fixture/tool', 'stable-identity', 0)
    const destination = await temporaryDirectory()
    await cp(join(root, 'repositories'), join(destination, 'repositories'), { recursive: true })
    const migrated = new ToolResultStore(new StoragePaths(destination), store.limits)
    expect(await migrated.page(session, first.page!.resultId, 1)).toEqual(first)
    expect(
      await new ToolGrantStore(migrated.paths).inspect(session, 'fixture/tool', 'stable-identity'),
    ).toMatchObject({ approved: true })
    const manifest = await readFile(
      join(store.paths.toolResult(session, first.page!.resultId), 'manifest.json'),
      'utf8',
    )
    expect(manifest).not.toContain(root)
  })

  it('enforces output quotas and does not publish partial output as complete success', async () => {
    const { store } = await setup()
    const output = store.output(session, 'tool')
    await output.append('x'.repeat(900))
    await expect(output.append('y'.repeat(200))).rejects.toThrow('size limit')
    const first = await output.finish('error')
    expect(first.page?.truncated).toBe(true)
    expect(first.status).toBe('error')
    const next = store.output(session, 'tool')
    await next.append('z'.repeat(900))
    await next.finish('success')
    const overflow = store.output(session, 'tool')
    await expect(overflow.append('q'.repeat(900))).rejects.toThrow('quota')
    await overflow.discard()
  })

  it('removes a cancelled writer without invalidating completed results', async () => {
    const { store } = await setup()
    const complete = store.output(session, 'tool')
    await complete.append('completed '.repeat(3))
    const result = await complete.finish('success')
    const pending = store.output(session, 'tool')
    await pending.append('unpublished '.repeat(5))
    await pending.discard()
    expect(await store.page(session, result.page!.resultId, 1)).toEqual(result)
  })
})
