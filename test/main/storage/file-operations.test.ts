import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  atomicWrite,
  commitWithRollback,
  OperationQueue,
  readBoundedUtf8,
} from '../../../src/main/storage/file-operations'
import { temporaryDirectory } from '../../support/project'

describe('Storage mechanics', () => {
  it('serializes one key without blocking independent keys or losing return values', async () => {
    const queue = new OperationQueue()
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const order: string[] = []
    const first = queue.run('same', async () => {
      order.push('first started')
      await held
      order.push('first finished')
      return 1
    })
    const second = queue.run('same', async () => {
      order.push('second')
      return 2
    })
    expect(await queue.run('other', async () => 3)).toBe(3)
    expect(order).toEqual(['first started'])
    release()
    expect(await Promise.all([first, second])).toEqual([1, 2])
    await queue.wait('same')
    expect(order).toEqual(['first started', 'first finished', 'second'])
  })

  it('reports failed writes to callers while allowing the next queued operation', async () => {
    const queue = new OperationQueue()
    const error = new Error('write failed')
    const first = queue.run('same', async () => {
      throw error
    })
    const second = queue.run('same', async () => 'next')
    await expect(first).rejects.toBe(error)
    expect(await second).toBe('next')
    await queue.wait('same')
    expect(await queue.run('same', async () => 'later')).toBe('later')
  })

  it('replaces a file atomically and leaves no staging files', async () => {
    const root = await temporaryDirectory()
    const directory = join(root, 'nested')
    const path = join(directory, 'settings.yaml')
    await atomicWrite(path, 'first')
    await atomicWrite(path, 'second')
    expect(await readFile(path, 'utf8')).toBe('second')
    expect(await readdir(directory)).toEqual(['settings.yaml'])
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('cleans up a failed staging write and preserves domain error mapping', async () => {
    const directory = await temporaryDirectory()
    const path = join(directory, 'occupied')
    await mkdir(path)
    const error = new Error('domain storage failure')
    const mapError = vi.fn(() => error)
    await expect(atomicWrite(path, 'content', mapError)).rejects.toBe(error)
    expect(mapError).toHaveBeenCalledOnce()
    expect(await readdir(directory)).toEqual(['occupied'])
  })

  it('reads UTF-8 files up to maxBytes, returns null on ENOENT, and rejects oversized files', async () => {
    const directory = await temporaryDirectory()
    const path = join(directory, 'data.json')
    expect(await readBoundedUtf8(path, 16)).toBeNull()

    await writeFile(path, '{"ok":true}', 'utf8')
    expect(await readBoundedUtf8(path, 16)).toBe('{"ok":true}')

    await expect(
      readBoundedUtf8(path, 4, { maxBytesMessage: 'Custom size limit exceeded.' }),
    ).rejects.toThrow('Custom size limit exceeded.')
  })

  it('commits primary and secondary writes, rolling back primary on secondary failure', async () => {
    const order: string[] = []
    const rollback = vi.fn(async () => {
      order.push('rollback')
    })
    const onRollbackFailure = vi.fn(() => new Error('unused'))

    const value = await commitWithRollback(
      async () => {
        order.push('primary')
      },
      async () => {
        order.push('secondary')
        return 'saved'
      },
      rollback,
      onRollbackFailure,
    )
    expect(value).toBe('saved')
    expect(order).toEqual(['primary', 'secondary'])
    expect(rollback).not.toHaveBeenCalled()
    expect(onRollbackFailure).not.toHaveBeenCalled()

    const secondaryError = new Error('secondary failed')
    await expect(
      commitWithRollback(
        async () => {},
        async () => {
          throw secondaryError
        },
        rollback,
        onRollbackFailure,
      ),
    ).rejects.toBe(secondaryError)
    expect(rollback).toHaveBeenCalledOnce()
    expect(onRollbackFailure).not.toHaveBeenCalled()

    const rollbackError = new Error('rollback failed')
    const combined = new Error('both failed')
    onRollbackFailure.mockReturnValueOnce(combined)
    await expect(
      commitWithRollback(
        async () => {},
        async () => {
          throw secondaryError
        },
        async () => {
          throw rollbackError
        },
        onRollbackFailure,
      ),
    ).rejects.toBe(combined)
    expect(onRollbackFailure).toHaveBeenCalledWith(secondaryError, rollbackError)
  })
})
