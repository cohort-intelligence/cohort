import { mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import type { PluginLibraryEntry } from '../../../src/shared/plugin-library'
import { SkillImporter } from '../../../src/main/plugins/skill-importer'

const manifest = (name: string) =>
  `---\nname: ${name}\ndescription: Useful project instructions.\n---\n# Instructions\n`

const blobHash = (content: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex')

async function skill(root: string, name: string) {
  const path = join(root, name)
  await mkdir(join(path, 'scripts'), { recursive: true })
  await writeFile(join(path, 'SKILL.md'), manifest(name))
  await writeFile(
    join(path, 'scripts', 'check.mjs'),
    'throw new Error("must not execute during import")\n',
  )
  return path
}

describe('Skill import preview and installation', () => {
  it('previews a collection, imports only selected Skills and leaves source files untouched', async () => {
    const source = await temporaryDirectory()
    const first = await skill(source, 'first')
    await skill(source, 'second')
    const destination = join(await temporaryDirectory(), 'skills')
    const importer = new SkillImporter(destination)
    const preview = await importer.preview(
      { type: 'local', value: source },
      new AbortController().signal,
    )
    expect(preview.skills.map((skill) => skill.name)).toEqual(['first', 'second'])
    expect(preview.skills[0]!.scripts).toEqual(['scripts/check.mjs'])
    await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
    const original = await readFile(join(first, 'SKILL.md'), 'utf8')
    await writeFile(join(first, 'SKILL.md'), manifest('changed-after-preview'))
    let saved: PluginLibraryEntry[] = []
    const entries = await importer.install(
      preview.id,
      [preview.skills[0]!.id],
      new AbortController().signal,
      async (value) => {
        saved = value
      },
    )
    expect(saved).toEqual(entries)
    expect(saved[0]!.skillDescription).toBe(preview.skills[0]!.description)
    expect(entries).toHaveLength(1)
    const plugin = entries[0]!.plugin
    if (plugin.type !== 'skill') throw new Error('Expected a Skill.')
    expect(await readFile(join(plugin.directory, 'SKILL.md'), 'utf8')).toBe(original)
    expect(await readFile(join(first, 'SKILL.md'), 'utf8')).toContain('changed-after-preview')
    expect(await readdir(destination)).toEqual([plugin.id])
  })

  it('cleans staged files after a failed save, retains the preview for retry, and consumes it only after success', async () => {
    const source = await skill(await temporaryDirectory(), 'fixture')
    const directory = join(await temporaryDirectory(), 'skills')
    const importer = new SkillImporter(directory)
    const preview = await importer.preview(
      { type: 'local', value: source },
      new AbortController().signal,
    )
    await expect(
      importer.install(preview.id, ['forged'], new AbortController().signal, async () => {}),
    ).rejects.toThrow('Select valid Skills')
    await expect(
      importer.install(
        preview.id,
        [preview.skills[0]!.id],
        new AbortController().signal,
        async () => {
          throw new Error('Save failed')
        },
      ),
    ).rejects.toThrow('Save failed')
    expect(await readdir(directory)).toEqual([])
    const entries = await importer.install(
      preview.id,
      [preview.skills[0]!.id],
      new AbortController().signal,
      async () => {},
    )
    expect(entries).toHaveLength(1)
    expect(await readdir(directory)).toEqual([entries[0]!.plugin.id])
    await expect(
      importer.install(
        preview.id,
        [preview.skills[0]!.id],
        new AbortController().signal,
        async () => {},
      ),
    ).rejects.toThrow(/expired|no longer available/)
  })

  it('keeps the approved snapshot after reading the preview for more than ten minutes', async () => {
    const source = await skill(await temporaryDirectory(), 'long-preview')
    const importer = new SkillImporter(join(await temporaryDirectory(), 'skills'))
    const original = await readFile(join(source, 'SKILL.md'), 'utf8')
    const preview = await importer.preview(
      { type: 'local', value: source },
      new AbortController().signal,
    )
    await writeFile(join(source, 'SKILL.md'), manifest('not-approved'))
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    try {
      const entries = await importer.install(
        preview.id,
        [preview.skills[0]!.id],
        new AbortController().signal,
        async () => {},
      )
      const plugin = entries[0]!.plugin
      if (plugin.type !== 'skill') throw new Error('Expected a Skill.')
      expect(await readFile(join(plugin.directory, 'SKILL.md'), 'utf8')).toBe(original)
    } finally {
      clock.mockRestore()
    }
  })

  it('rejects malformed Skills and symbolic links before import', async () => {
    const source = await temporaryDirectory()
    await writeFile(join(source, 'SKILL.md'), '# Missing metadata')
    const importer = new SkillImporter(join(await temporaryDirectory(), 'skills'))
    await expect(
      importer.preview({ type: 'local', value: source }, new AbortController().signal),
    ).rejects.toThrow('frontmatter')
    await writeFile(join(source, 'SKILL.md'), manifest('valid'))
    await symlink(
      await temporaryDirectory(),
      join(source, 'linked'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
    await expect(
      importer.preview({ type: 'local', value: source }, new AbortController().signal),
    ).rejects.toThrow('symbolic links')
  })

  it('rejects concurrent imports and does not evict a snapshot while it is being saved', async () => {
    const source = await skill(await temporaryDirectory(), 'in-progress')
    const directory = join(await temporaryDirectory(), 'skills')
    const importer = new SkillImporter(directory)
    const signal = new AbortController().signal
    const preview = await importer.preview({ type: 'local', value: source }, signal)
    let resume!: () => void
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    const save = vi.fn(async () => gate)
    const pending = importer.install(preview.id, [preview.skills[0]!.id], signal, save)
    try {
      await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
      await expect(
        importer.install(preview.id, [preview.skills[0]!.id], signal, save),
      ).rejects.toThrow('already in progress')
      for (let index = 0; index < 3; index += 1)
        await importer.preview({ type: 'local', value: source }, signal)
    } finally {
      resume()
      await pending
    }
    expect(save).toHaveBeenCalledOnce()
    expect(await readdir(directory)).toHaveLength(1)
  })

  it('pins a 194-file import, stays within the REST budget, and retries only missing checksum-verified downloads', async () => {
    const commit = 'a'.repeat(40)
    const tree = 'b'.repeat(40)
    const documents = [
      { path: 'skills/remote/SKILL.md', content: manifest('remote'), mode: '100644' },
      { path: 'skills/remote/scripts/run.mjs', content: '// supporting script\n', mode: '100755' },
      ...Array.from({ length: 192 }, (_, index) => ({
        path: `skills/remote/references/file-${index}.md`,
        content: `Reference ${index}\n`,
        mode: '100644',
      })),
    ]
    const contents = new Map(documents.map((file) => [blobHash(file.content), file.content]))
    const md = blobHash(documents[0]!.content)
    let apiCalls = 0
    let active = 0
    let peak = 0
    const downloads = new Map<string, number>()
    const request = vi.fn<typeof fetch>(async (input, options) => {
      const url = String(input)
      expect(options?.redirect).toBe('error')
      if (url.startsWith('https://raw.githubusercontent.com/')) {
        expect(url).toMatch(new RegExp(`/owner/repo/${commit}/`))
        const path = url.slice(`https://raw.githubusercontent.com/owner/repo/${commit}/`.length)
        const file = documents.find((file) => file.path === decodeURIComponent(path))
        if (!file) throw new Error(`Unexpected raw file ${url}`)
        const attempt = (downloads.get(path) ?? 0) + 1
        downloads.set(path, attempt)
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, 2))
        active -= 1
        if (path.endsWith('/file-5.md') && attempt === 1)
          return new Response('Temporary file download failure', { status: 503 })
        if (path.endsWith('/file-191.md') && attempt === 1)
          return new Response('This content was not approved in the preview.')
        return new Response(file.content)
      }
      apiCalls += 1
      if (apiCalls > 60)
        return Response.json({ message: 'API rate limit exceeded' }, { status: 403 })
      let body: unknown
      if (url.endsWith('/owner/repo')) body = { default_branch: 'main' }
      else if (url.endsWith('/commits/main'))
        body = { sha: commit, commit: { tree: { sha: tree } } }
      else if (url.includes('/git/trees/'))
        body = {
          sha: tree,
          truncated: false,
          tree: [
            ...documents.map((file) => ({
              path: file.path,
              mode: file.mode,
              type: 'blob',
              sha: blobHash(file.content),
              size: Buffer.byteLength(file.content),
            })),
            {
              path: 'unrelated/SKILL.md',
              mode: '100644',
              type: 'blob',
              sha: md,
              size: Buffer.byteLength(contents.get(md)!),
            },
          ],
        }
      else {
        const content = contents.get(url.slice(url.lastIndexOf('/') + 1))
        if (content === undefined) throw new Error(`Unexpected test request ${url}`)
        body = {
          encoding: 'base64',
          size: Buffer.byteLength(content),
          content: Buffer.from(content).toString('base64'),
        }
      }
      return Response.json(body)
    })
    const directory = join(await temporaryDirectory(), 'skills')
    const importer = new SkillImporter(directory, request)
    const preview = await importer.preview(
      { type: 'github', value: 'https://github.com/owner/repo/tree/main/skills' },
      new AbortController().signal,
    )
    expect(preview.skills).toHaveLength(1)
    expect(preview.skills[0]!.files).toHaveLength(194)
    expect(request.mock.calls).toHaveLength(4)
    const save = vi.fn(async () => {})
    const install = () =>
      importer.install(preview.id, [preview.skills[0]!.id], new AbortController().signal, save)
    await expect(install()).rejects.toThrow('HTTP 503')
    expect(save).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
    await expect(install()).rejects.toThrow('does not match the previewed revision')
    expect(save).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
    const entries = await install()
    expect(save).toHaveBeenCalledOnce()
    expect(entries[0]!.source).toMatchObject({ revision: commit, subdirectory: 'skills/remote' })
    expect(apiCalls).toBe(3)
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(4)
    expect([...downloads.values()].reduce((total, count) => total + count, 0)).toBe(196)
    expect(downloads.get('skills/remote/references/file-5.md')).toBe(2)
    expect(downloads.get('skills/remote/references/file-191.md')).toBe(2)
    const plugin = entries[0]!.plugin
    if (plugin.type !== 'skill') throw new Error('Expected a Skill.')
    expect(await readFile(join(plugin.directory, 'scripts', 'run.mjs'), 'utf8')).toBe(
      documents[1]!.content,
    )
  })

  it('updates the exact GitHub Skill folder via a chosen ref and downloads only the reviewed revision', async () => {
    const api = 'https://api.github.com/repos/owner/release'
    const raw = 'https://raw.githubusercontent.com/owner/release'
    const first = 'a'.repeat(40)
    const second = 'b'.repeat(40)
    const later = 'c'.repeat(40)
    const folder = 'skills/review'
    const manifestPath = `${folder}/SKILL.md`
    const instructionsPath = `${folder}/notes.md`
    const content = manifest('release-review')
    let head = first
    const notes = (revision: string) => `Notes for ${revision}\n`
    const blob = (path: string, value: string) => ({
      path,
      mode: '100644',
      type: 'blob',
      sha: blobHash(value),
      size: Buffer.byteLength(value),
    })
    const request = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === api) return Response.json({ default_branch: 'main' })
      if (url === `${api}/commits/main` || url === `${api}/commits/release%2Fstable`) {
        return Response.json({ sha: head, commit: { tree: { sha: head } } })
      }
      if (url.startsWith(`${api}/git/trees/`)) {
        const revision = url.match(/([a-f0-9]{40})\?/)?.[1]
        if (!revision) throw new Error('Expected the resolved tree.')
        return Response.json({
          sha: revision,
          truncated: false,
          tree: [
            blob(manifestPath, content),
            blob(instructionsPath, notes(revision)),
            ...(revision === first ? [] : [blob('skills/sibling/SKILL.md', manifest('sibling'))]),
          ],
        })
      }
      const [revision, ...file] = url.slice(raw.length + 1).split('/')
      if (url.startsWith(`${raw}/`) && file.join('/') === manifestPath) return new Response(content)
      if (url.startsWith(`${raw}/`) && revision && file.join('/') === instructionsPath)
        return new Response(notes(revision))
      throw new Error(`Unexpected request: ${url}`)
    })
    const importer = new SkillImporter(join(await temporaryDirectory(), 'skills'), request)
    const signal = new AbortController().signal
    const preview = await importer.preview(
      {
        type: 'github',
        value: 'https://github.com/owner/release/tree/main/skills/review',
      },
      signal,
    )
    const [entry] = await importer.install(
      preview.id,
      [preview.skills[0]!.id],
      signal,
      async () => {},
    )
    if (entry?.plugin.type !== 'skill') throw new Error('Expected the installed Skill.')
    expect(entry.source).toMatchObject({ revision: first, ref: 'main', subdirectory: folder })
    head = second
    await expect(
      importer.prepareReplacement(
        {
          ...entry,
          source: { ...entry.source, ref: undefined },
        },
        signal,
      ),
    ).rejects.toThrow('Choose a GitHub branch or commit')
    const update = await importer.prepareReplacement(entry, signal, 'release/stable')
    expect(update.plan.source).toMatchObject({
      revision: second,
      ref: 'release/stable',
      subdirectory: folder,
    })
    expect(update.changes).toEqual(['Changed: notes.md'])
    head = later
    await importer.replace(entry, update, signal, async () => {})
    expect(await readFile(join(entry.plugin.directory, 'notes.md'), 'utf8')).toBe(notes(second))
    expect(request.mock.calls.some(([url]) => String(url).includes(later))).toBe(false)
  })

  it('rejects non-GitHub sources and oversized local files with explicit errors', async () => {
    const importer = new SkillImporter(join(await temporaryDirectory(), 'skills'))
    await expect(
      importer.preview(
        { type: 'github', value: 'https://example.invalid/owner/repo' },
        new AbortController().signal,
      ),
    ).rejects.toThrow('github.com')
    const source = await skill(await temporaryDirectory(), 'large')
    await writeFile(join(source, 'large.bin'), Buffer.alloc(4 * 1024 * 1024 + 1))
    await expect(
      importer.preview({ type: 'local', value: source }, new AbortController().signal),
    ).rejects.toThrow('4 MiB')
  })
})
