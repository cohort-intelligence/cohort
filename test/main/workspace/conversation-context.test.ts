import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discussionSchema, type SharedKnowledge } from '../../../src/shared/contracts'
import { toolSessionId } from '../../../src/main/storage/paths'
import { AttachmentStore } from '../../../src/main/workspace/attachment-store'
import {
  discussionContext,
  discussionKnowledge,
  readConversationContext,
} from '../../../src/main/workspace/conversation-context'
import { temporaryDirectory } from '../../support/project'

function discussion() {
  return discussionSchema.parse({
    id: 'discussion',
    projectId: 'project',
    memberId: 'coordinator',
    title: 'Context',
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    status: 'idle',
    error: null,
    contextFiles: [],
    messages: [],
  })
}

describe('conversation context', () => {
  it.each([false, true])(
    'enforces the exact 96,000-character context boundary with project files: %s',
    async (includeProjectFile) => {
      const directory = await temporaryDirectory()
      const store = new AttachmentStore(join(directory, 'data'))
      const selected = discussion()
      const projectContext = includeProjectFile ? 'Context file: project.txt\nKnown source\n\n' : ''
      const importedPrefix = 'External reference file: external.txt\n'
      const content = 'x'.repeat(96_000 - projectContext.length - importedPrefix.length)
      const external = join(directory, 'external.txt')
      if (includeProjectFile) {
        await writeFile(join(directory, 'project.txt'), 'Known source')
        selected.contextFiles = ['project.txt']
      }
      await writeFile(external, content)
      selected.contextAttachments = await store.importPaths(
        toolSessionId(selected.projectId, selected.id),
        [external],
        'file',
      )
      expect(await readConversationContext(store, selected, directory)).toBe(
        `${projectContext}${importedPrefix}${content}`,
      )
      expect((await readConversationContext(store, selected, directory)).length).toBe(96_000)
      await writeFile(external, `${content}x`)
      selected.contextAttachments = await store.importPaths(
        toolSessionId(selected.projectId, selected.id),
        [external],
        'file',
      )
      await expect(readConversationContext(store, selected, directory)).rejects.toThrow(
        '96,000-character',
      )
    },
  )

  it('uses only the latest 30 completed non-reasoning messages and retains the 32,000-character cap', () => {
    const selected = discussion()
    selected.messages = Array.from({ length: 35 }, (_, index) => ({
      id: `message-${index}`,
      role: 'assistant',
      memberId: 'coordinator',
      content: `Message ${index}`,
      status: 'complete',
      createdAt: index,
    }))
    selected.messages.push(
      { ...selected.messages[0]!, id: 'reasoning', kind: 'reasoning', content: 'Hidden reasoning' },
      { ...selected.messages[0]!, id: 'queued', queued: true, content: 'Queued message' },
      { ...selected.messages[0]!, id: 'failed', status: 'error', content: 'Failed message' },
    )
    const context = discussionContext(selected)
    expect(context.split('\n')).toHaveLength(30)
    expect(context.split('\n')[0]).toBe('[coordinator -> team]: Message 5')
    expect(context.split('\n').at(-1)).toBe('[coordinator -> team]: Message 34')
    expect(context).not.toContain('Hidden reasoning')
    expect(context).not.toContain('Queued message')
    expect(context).not.toContain('Failed message')
    selected.messages = [{ ...selected.messages[0]!, content: 'x'.repeat(32_100) }]
    expect(discussionContext(selected)).toBe('x'.repeat(32_000))
  })

  it('scopes confirmed knowledge and superseding records to the owning repository and discussion', () => {
    const record = (id: string, changes: Partial<SharedKnowledge> = {}): SharedKnowledge => ({
      id,
      projectId: 'project',
      discussionId: 'discussion',
      content: id,
      createdAt: 1,
      supersedes: null,
      ...changes,
    })
    const knowledge = [
      record('global', { discussionId: null }),
      record('old'),
      record('local', { supersedes: 'old' }),
      record('other-discussion', { discussionId: 'another-discussion' }),
      record('other-repository', { projectId: 'another-project', supersedes: 'local' }),
    ]
    expect(discussionKnowledge(knowledge, discussion()).map((entry) => entry.id)).toEqual([
      'global',
      'local',
    ])
  })
})
