import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cleanupStaleRuntimeDirectories } from '../../../../src/main/agents/runtime/cleanup'
import { WorkspaceController } from '../../../../src/main/workspace/workspace-controller'
import { temporaryDirectory } from '../../../support/project'

describe('Stale runtime directory cleanup', () => {
  it('removes orphaned temporary run directories while preserving persistent state, files and symlinks', async () => {
    const root = await temporaryDirectory()
    const outside = await temporaryDirectory()
    await writeFile(join(outside, 'keep.txt'), 'preserved')

    // Stale temporary directories that should be removed
    const stale = [
      join(root, 'claude', 'connection-stale1'),
      join(root, 'claude', 'instructions-stale1'),
      join(root, 'codex', 'run-stale2'),
      join(root, 'copilot', 'connection-stale3'),
      join(root, 'gemini', 'session-stale4'),
      join(root, 'copilot-catalog-stale5'),
      join(root, 'cursor', 'session-stale6'),
    ]
    for (const dir of stale) {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'temp.json'), '{}')
    }

    // Persistent directories and markers that must be preserved
    await mkdir(join(root, 'claude', 'accounts'), { recursive: true })
    await mkdir(join(root, 'codex', 'accounts'), { recursive: true })
    await mkdir(join(root, 'copilot', 'accounts'), { recursive: true })
    await mkdir(join(root, 'gemini', 'profile'), { recursive: true })
    await writeFile(join(root, 'gemini', 'personal-sign-in'), 'oauth-personal\n')

    // Edge cases that must NOT be removed: exact prefix with empty suffix, regular files, symlinks/junctions
    await mkdir(join(root, 'claude', 'connection-'), { recursive: true })
    await writeFile(join(root, 'gemini', 'session-file'), 'not-a-directory')
    await symlink(
      outside,
      join(root, 'claude', 'connection-link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )

    await cleanupStaleRuntimeDirectories(root)

    expect((await readdir(join(root, 'claude'))).sort()).toEqual([
      'accounts',
      'connection-',
      'connection-link',
    ])
    expect(await readdir(join(root, 'cursor'))).toEqual([])
    expect(await readdir(join(root, 'codex'))).toEqual(['accounts'])
    expect(await readdir(join(root, 'copilot'))).toEqual(['accounts'])
    expect((await readdir(join(root, 'gemini'))).sort()).toEqual([
      'personal-sign-in',
      'profile',
      'session-file',
    ])
    expect(await readdir(root)).not.toContain('copilot-catalog-stale5')
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('preserved')
  })

  it('ignores missing directories without failing', async () => {
    const root = await temporaryDirectory()
    await expect(cleanupStaleRuntimeDirectories(join(root, 'nonexistent'))).resolves.toBeUndefined()
  })

  it('sweeps orphaned temp run directories during WorkspaceController initialization', async () => {
    const root = await temporaryDirectory()
    await mkdir(join(root, 'claude', 'connection-orphan'), { recursive: true })
    await mkdir(join(root, 'claude', 'accounts'), { recursive: true })
    await mkdir(join(root, 'gemini', 'session-orphan'), { recursive: true })
    await mkdir(join(root, 'gemini', 'profile'), { recursive: true })
    await mkdir(join(root, 'copilot-catalog-orphan'), { recursive: true })

    const controller = new WorkspaceController(root)
    try {
      await controller.initialize()
      expect(await readdir(join(root, 'claude'))).toEqual(['accounts'])
      expect(await readdir(join(root, 'gemini'))).toEqual(['profile'])
      expect(await readdir(root)).not.toContain('copilot-catalog-orphan')
    } finally {
      await controller.shutdown()
    }
  })
})
