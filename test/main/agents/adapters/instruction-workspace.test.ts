import { link, mkdir, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stageInstructionWorkspace } from '../../../../src/main/agents/adapters/instruction-workspace'
import { temporaryDirectory } from '../../../support/project'

describe('isolated native instruction workspace', () => {
  it('rejects a hard link instead of exposing a file outside the selected project', async () => {
    const root = await temporaryDirectory()
    const project = join(root, 'project')
    const destination = join(root, 'workspace')
    const outside = join(root, 'outside.md')
    await mkdir(project)
    await writeFile(outside, 'Not a project instruction.')
    await link(outside, join(project, 'AGENTS.md'))
    await expect(
      stageInstructionWorkspace(
        project,
        destination,
        { files: ['AGENTS.md'] },
        new AbortController().signal,
      ),
    ).rejects.toThrow('Project instruction files cannot be linked')
    expect(await readdir(destination)).toEqual([])
  })

  it('does not follow a linked configuration directory to find instruction files', async () => {
    const project = await temporaryDirectory()
    const outside = await temporaryDirectory()
    const destination = join(project, 'workspace')
    await writeFile(join(outside, 'CLAUDE.md'), 'Not a project instruction.')
    await symlink(
      outside,
      join(project, '.claude'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(
      stageInstructionWorkspace(
        project,
        destination,
        { files: [join('.claude', 'CLAUDE.md')] },
        new AbortController().signal,
      ),
    ).rejects.toThrow('Expected an unlinked project instruction directory')
    expect(await readdir(destination)).toEqual([])
  })
})
