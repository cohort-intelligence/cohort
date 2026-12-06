import { describe, expect, it } from 'vitest'
import { codexModels } from '../../../../../src/main/agents/adapters/codex/models'
import { CodexAccount } from '../../../../../src/main/agents/adapters/codex/account'
import { fakeCodex } from './test-support'
import { temporaryDirectory } from '../../../../support/project'
import { join } from 'node:path'

function model(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    model: id,
    displayName: `Model ${id}`,
    hidden: false,
    supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
    defaultReasoningEffort: 'high',
    inputModalities: ['text', 'image', 'audio'],
    isDefault: false,
    ...overrides,
  }
}

describe('Codex model catalogue', () => {
  it('reads every page, excludes hidden models and preserves wire IDs, defaults and capabilities', async () => {
    const client = fakeCodex()
    client.request
      .mockResolvedValueOnce({
        data: [
          model('catalog-row', { model: 'wire-model', isDefault: true }),
          model('hidden', { hidden: true }),
        ],
        nextCursor: 'next-page',
      })
      .mockResolvedValueOnce({
        data: [model('second', { inputModalities: ['text'], supportedReasoningEfforts: [] })],
        nextCursor: null,
      })
    expect(await codexModels(client)).toEqual([
      {
        id: 'wire-model',
        name: 'Model catalog-row',
        aliases: ['catalog-row'],
        isDefault: true,
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['low', 'high'],
        defaultReasoningEffort: 'high',
        supportsVision: true,
      },
      {
        id: 'second',
        name: 'Model second',
        isDefault: false,
        supportsReasoningEffort: false,
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'high',
        supportsVision: false,
      },
    ])
    expect(client.request.mock.calls).toEqual([
      ['model/list', { cursor: null, limit: 100, includeHidden: false }],
      ['model/list', { cursor: 'next-page', limit: 100, includeHidden: false }],
    ])
  })

  it('retains a model with newer discovery-only effort names without offering unsupported session overrides', async () => {
    const client = fakeCodex()
    client.request.mockResolvedValue({
      data: [
        model('new-capability', {
          supportedReasoningEfforts: [
            { reasoningEffort: 'future-effort' },
            { reasoningEffort: 'high' },
          ],
          defaultReasoningEffort: 'future-effort',
        }),
      ],
      nextCursor: null,
    })
    expect(await codexModels(client)).toEqual([
      {
        id: 'new-capability',
        name: 'Model new-capability',
        isDefault: false,
        supportsReasoningEffort: true,
        supportedReasoningEfforts: ['high'],
        supportsVision: true,
      },
    ])
  })

  it('rejects repeated cursors instead of returning a silently truncated catalogue', async () => {
    const client = fakeCodex()
    client.request.mockResolvedValue({ data: [], nextCursor: 'repeat' })
    await expect(codexModels(client)).rejects.toThrow('repeated')
    expect(client.request).toHaveBeenCalledTimes(2)
  })

  it('rejects a catalogue exceeding the shared 1000-model bound', async () => {
    const client = fakeCodex()
    client.request
      .mockResolvedValueOnce({
        data: Array.from({ length: 1000 }, (_, index) => model(`model-${index}`)),
        nextCursor: 'overflow',
      })
      .mockResolvedValueOnce({ data: [model('overflow')], nextCursor: null })
    await expect(codexModels(client)).rejects.toThrow('exceeds 1000')
  })

  it('keeps native authentication and reports a catalogue error without preventing sign-out', async () => {
    const client = fakeCodex()
    const original = client.request.getMockImplementation()!
    let signedIn = true
    client.request.mockImplementation(async (method, params) => {
      if (method === 'model/list') throw new Error('Catalogue unavailable')
      if (method === 'account/read')
        return { account: signedIn ? { type: 'chatgpt' } : null, requiresOpenaiAuth: true }
      if (method === 'account/logout') {
        signedIn = false
        return {}
      }
      return original(method, params)
    })
    const directory = await temporaryDirectory()
    const account = new CodexAccount(
      directory,
      () => ({ CODEX_HOME: join(directory, 'native') }),
      () => client,
    )
    expect(await account.check(new AbortController().signal)).toMatchObject({
      status: 'ready',
      authenticated: true,
      models: [],
      modelsError: 'Catalogue unavailable',
    })
    await expect(account.listModels(new AbortController().signal)).rejects.toThrow(
      'Catalogue unavailable',
    )
    client.request.mockClear()
    await expect(account.logout(new AbortController().signal)).resolves.toMatchObject({
      authenticated: false,
    })
    expect(client.request.mock.calls.map(([method]) => method)).not.toContain('model/list')
  })
})
