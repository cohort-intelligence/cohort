import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readProjectFile } from '../../../src/main/projects/project-files'
import { temporaryDirectory } from '../../support/project'

describe('bounded read-only UTF-8 previews', () => {
  it('preserves whitespace, Unicode, CRLF and a trailing newline exactly', async () => {
    const root = await temporaryDirectory()
    const content = '\t const text = "文件 🙂"  \r\n\r\n'
    await writeFile(join(root, 'sample.ts'), content)
    expect(await readProjectFile(root, 'sample.ts')).toEqual({
      path: 'sample.ts',
      content,
      language: 'ts',
    })
  })

  it('accepts exactly 1 MiB and rejects one additional byte without truncation', async () => {
    const root = await temporaryDirectory()
    const content = 'x'.repeat(1024 * 1024)
    await writeFile(join(root, 'limit.txt'), content)
    expect((await readProjectFile(root, 'limit.txt')).content).toBe(content)
    await writeFile(join(root, 'limit.txt'), `${content}x`)
    await expect(readProjectFile(root, 'limit.txt')).rejects.toThrow('1 MiB')
  })

  it('rejects binary, invalid UTF-8, missing files and directories explicitly', async () => {
    const root = await temporaryDirectory()
    await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2]))
    await writeFile(join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]))
    await mkdir(join(root, 'directory'))
    await expect(readProjectFile(root, 'binary.bin')).rejects.toThrow('Binary')
    await expect(readProjectFile(root, 'invalid.txt')).rejects.toThrow('UTF-8')
    await expect(readProjectFile(root, 'missing.txt')).rejects.toThrow()
    await expect(readProjectFile(root, 'directory')).rejects.toThrow(/directory|regular file/i)
  })

  it('rejects traversal, Git metadata and directory links escaping the root', async () => {
    const root = await temporaryDirectory()
    const outside = await temporaryDirectory()
    await writeFile(join(outside, 'outside.txt'), 'Not a project file')
    await symlink(outside, join(root, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(readProjectFile(root, join('..', 'outside.txt'))).rejects.toThrow(
      'outside this project',
    )
    await expect(readProjectFile(root, join('.git', 'config'))).rejects.toThrow('Git metadata')
    await expect(readProjectFile(root, join('outside', 'outside.txt'))).rejects.toThrow(
      'symbolic link',
    )
  })
})
