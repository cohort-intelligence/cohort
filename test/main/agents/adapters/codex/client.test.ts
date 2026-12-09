import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  bundledCodexExecutable,
  CodexClient,
  CODEX_MESSAGE_LIMIT,
} from '../../../../../src/main/agents/adapters/codex/client'
import { temporaryDirectory } from '../../../../support/project'

async function withClient(work: (client: CodexClient) => Promise<void>) {
  const directory = await temporaryDirectory()
  await copyFile(resolve('test', 'support', 'codex-process.mjs'), join(directory, 'app-server'))
  const client = new CodexClient({ cwd: directory, env: { ...process.env } }, process.execPath)
  try {
    await work(client)
  } finally {
    await client.close()
  }
}

describe('Codex bundled executable resolution', () => {
  it('resolves the actual matching platform package and never a global command', () => {
    expect(bundledCodexExecutable()).toContain('@openai')
    expect(() => bundledCodexExecutable('win32', 'ia32')).toThrow('not bundled')
    expect(() =>
      bundledCodexExecutable('win32', 'x64', () => {
        throw new Error('Missing package')
      }),
    ).toThrow('bundled Codex runtime is missing')
  })

  it('uses the vendor/bin layout on every supported target', async () => {
    const root = await temporaryDirectory()
    const targets: [NodeJS.Platform, string, string][] = [
      ['win32', 'x64', 'x86_64-pc-windows-msvc'],
      ['win32', 'arm64', 'aarch64-pc-windows-msvc'],
      ['darwin', 'x64', 'x86_64-apple-darwin'],
      ['darwin', 'arm64', 'aarch64-apple-darwin'],
      ['linux', 'x64', 'x86_64-unknown-linux-musl'],
      ['linux', 'arm64', 'aarch64-unknown-linux-musl'],
    ]
    for (const [platform, arch, target] of targets) {
      const name = platform === 'win32' ? 'codex.exe' : 'codex'
      const binary = join(root, 'vendor', target, 'bin', name)
      await mkdir(join(root, 'vendor', target, 'bin'), { recursive: true })
      await writeFile(binary, '')
      let dependency = ''
      expect(
        bundledCodexExecutable(platform, arch, (name) => {
          dependency = name
          return join(root, 'package.json')
        }),
      ).toBe(binary)
      expect(dependency).toBe(`@openai/codex-${platform}-${arch}/package.json`)
    }
  })
})

describe('bounded Codex JSON-RPC transport', () => {
  it('matches responses and preserves split UTF-8 notification frames', async () =>
    withClient(async (client) => {
      await expect(client.request('fixture/echo', { value: 'echo' })).resolves.toEqual({
        value: 'echo',
      })
      await expect(client.request('fixture/unicode', {})).resolves.toBe('sent')
      await expect(client.next()).resolves.toEqual({
        id: undefined,
        method: 'fixture/notification',
        params: '\u4e2d\u6587',
      })
      await client.respond('server-request', { success: true })
      await client.reject('server-request', 'Denied.')
    }))

  it.each([
    ['fixture/invalid', 'invalid JSON'],
    ['fixture/duplicate', 'repeated a request ID'],
    ['fixture/flood', 'event queue limit'],
    ['fixture/exit', 'Fixture process failed explicitly'],
  ])('surfaces %s as a failed request rather than a successful result', async (method, error) =>
    withClient(async (client) => {
      await expect(client.request(method, {})).rejects.toThrow(error)
      await expect(client.next()).rejects.toThrow(error)
    }),
  )

  it('enforces the exact incoming and outgoing message size cap', async () =>
    withClient(async (client) => {
      await expect(
        client.notify('fixture/oversize', { text: 'x'.repeat(CODEX_MESSAGE_LIMIT) }),
      ).rejects.toThrow('message size limit')
      await expect(
        client.request('fixture/oversize', { bytes: CODEX_MESSAGE_LIMIT + 1 }),
      ).rejects.toThrow('message is too large')
    }))

  it('rejects all pending requests and event reads when closed and makes close idempotent', async () =>
    withClient(async (client) => {
      const requests = Array.from({ length: 64 }, () => client.request('fixture/hang', {}))
      const pending = Promise.allSettled(requests)
      const waiting = expect(client.next()).rejects.toThrow('closed')
      await expect(client.request('fixture/hang', {})).rejects.toThrow('Too many pending')
      const close = client.close()
      expect(client.close()).toBe(close)
      await close
      expect((await pending).every((result) => result.status === 'rejected')).toBe(true)
      await waiting
      await expect(client.request('fixture/echo', {})).rejects.toThrow('closed')
    }))

  it('terminates descendant processes holding stdio open when closing', async () => {
    let descendantPid: number | undefined
    try {
      await withClient(async (client) => {
        const response = (await client.request('fixture/descendant', {})) as { pid?: number }
        expect(typeof response.pid).toBe('number')
        descendantPid = response.pid
        await client.close()
        await vi.waitFor(() => expect(() => process.kill(descendantPid!, 0)).toThrow())
      })
    } finally {
      if (descendantPid !== undefined) {
        try {
          process.kill(descendantPid, 'SIGKILL')
        } catch {
          // Process already exited.
        }
      }
    }
  }, 15_000)
})
