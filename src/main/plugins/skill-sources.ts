import { createHash, randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { isMap, parseDocument } from 'yaml'
import { z } from 'zod'
import { pluginVersionSchema, type PluginLibraryEntry } from '../../shared/plugin-library'
import { isWithin } from '../projects/project-files'
import { readResponseBody } from '../network/response-body'
import { gitBlobHash, sourceRevisionReader } from './source-revision'

const MAX_FILE_BYTES = 4 * 1024 * 1024

export const MAX_SKILL_SNAPSHOT_BYTES = 32 * 1024 * 1024

const MAX_IMPORT_FILES = 1000
export const MAX_SKILL_SNAPSHOT_FILES = 10_000
const MAX_SOURCE_DIRECTORIES = 5000
export const SKILL_DOWNLOAD_BATCH_SIZE = 4

const treeSchema = z.object({
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  truncated: z.boolean(),
  tree: z.array(
    z.object({
      path: z.string(),
      mode: z.string(),
      type: z.string(),
      sha: z.string().regex(/^[a-f0-9]{40}$/),
      size: z.number().int().nonnegative().optional(),
    }),
  ),
})

interface GitBlob {
  sha: string
  size: number
}

interface ImportFile {
  path: string
  mode: number
  content?: Buffer
  blob?: GitBlob
}

export interface SkillPlan {
  id: string
  name: string
  description: string
  version?: string
  source: PluginLibraryEntry['source']
  files: ImportFile[]
  repository?: string
  relativeDirectory?: string
  warnings?: string[]
}

export function skillFingerprint(plan: SkillPlan): string {
  const hash = createHash('sha256')
  for (const file of [...plan.files].sort((a, b) => a.path.localeCompare(b.path))) {
    if (!file.content) throw new Error('The Skill snapshot is missing file contents.')
    hash.update(JSON.stringify([file.path, file.mode, file.content.length]))
    hash.update(file.content)
  }
  return hash.digest('hex')
}

export function skillPreview(plan: SkillPlan) {
  return {
    id: plan.id,
    name: plan.name,
    description: plan.description,
    source: `${plan.source.location}${plan.source.subdirectory ? ` / ${plan.source.subdirectory}` : ''}`,
    ...(plan.source.revision ? { revision: plan.source.revision } : {}),
    subdirectory: plan.relativeDirectory ?? plan.source.subdirectory,
    files: plan.files.map((file) => file.path),
    scripts: plan.files
      .filter(
        (file) =>
          file.path.startsWith('scripts/') ||
          /\.(py|js|ts|mjs|cjs|sh|ps1|bat|cmd)$/i.test(file.path),
      )
      .map((file) => file.path),
  }
}

function safePath(path: string): void {
  if (
    !path ||
    path.includes('\\') ||
    path.includes('\0') ||
    path
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[<>:"|?*]/.test(part) ||
          /[. ]$/.test(part) ||
          /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw new Error(`The Skill contains an unsafe or unsupported file path: ${path}`)
}

export function skillMetadata(
  content: Buffer,
  location: string,
): { name: string; description: string; version?: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(
    content.toString('utf8').replace(/^\uFEFF/, ''),
  )
  if (!match) throw new Error(`${location}: SKILL.md needs name and description frontmatter.`)
  const document = parseDocument(match[1]!, { uniqueKeys: true })
  if (document.errors.length) throw new Error(`${location}: invalid SKILL.md frontmatter.`)
  const parsed = z
    .object({
      name: z.string().trim().min(1).max(80),
      description: z.string().trim().min(1).max(8000),
      version: z.unknown().optional(),
      metadata: z.unknown().optional(),
    })
    .safeParse(document.toJS({ maxAliasCount: 20 }))
  if (!parsed.success)
    throw new Error(`${location}: SKILL.md needs a name (up to 80 characters) and description.`)
  const { name, description, version: declared, metadata } = parsed.data
  const metadataVersion =
    typeof metadata === 'object' && metadata !== null && 'version' in metadata
      ? metadata.version
      : undefined
  for (const raw of [metadataVersion, declared]) {
    const version = pluginVersionSchema.safeParse(typeof raw === 'number' ? String(raw) : raw)
    if (version.success) return { name, description, version: version.data }
  }
  return { name, description }
}

export async function inspectSkill(directory: string) {
  return skillMetadata(await readSkillResource(await realpath(directory), 'SKILL.md'), directory)
}

export async function readSkillResource(
  canonicalDirectory: string,
  path: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  signal?.throwIfAborted()
  safePath(path)
  const file = join(canonicalDirectory, path)
  const entry = await lstat(file)
  if (relative(file, await realpath(file)) || entry.isSymbolicLink() || entry.nlink > 1)
    throw new Error('Linked Skill resources are not allowed.')
  if (!entry.isFile() || entry.size > MAX_FILE_BYTES)
    throw new Error('A Skill resource must be a regular file no larger than 4 MiB.')
  const isSameFile = (info: Stats) =>
    info.isFile() &&
    info.dev === entry.dev &&
    info.ino === entry.ino &&
    info.nlink === entry.nlink &&
    info.size === entry.size &&
    info.mtimeMs === entry.mtimeMs
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    if (!isSameFile(await handle.stat()))
      throw new Error('The Skill resource changed while opening.')
    signal?.throwIfAborted()
    const content = Buffer.alloc(entry.size + 1)
    const { bytesRead } = await handle.read(content, 0, content.length, 0)
    if (
      bytesRead !== entry.size ||
      !isSameFile(await lstat(file)) ||
      relative(file, await realpath(file))
    )
      throw new Error('The Skill resource changed while reading.')
    signal?.throwIfAborted()
    return content.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

export class SkillSources {
  constructor(private readonly request: typeof fetch) {}

  private async github(path: string, signal: AbortSignal): Promise<unknown> {
    const response = await this.request(`https://api.github.com/repos/${path}`, {
      signal,
      redirect: 'error',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Cohort' },
    })
    if (!response.ok)
      throw new Error(
        `GitHub returned HTTP ${response.status}. Use an accessible public repository and a valid branch or commit; rate limits may require trying again later.`,
      )
    return JSON.parse(
      (await this.readBody(response, 10 * 1024 * 1024, 'GitHub response')).toString('utf8'),
    )
  }

  private readBody(response: Response, limit: number, location: string): Promise<Buffer> {
    return readResponseBody(response, limit, {
      empty: `${location} returned an empty response.`,
      tooLarge: `${location} exceeds the ${limit / (1024 * 1024)} MiB limit.`,
    })
  }

  async remoteFile(
    repository: string,
    revision: string,
    path: string,
    blob: GitBlob,
    signal: AbortSignal,
  ): Promise<Buffer> {
    safePath(path)
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    const response = await this.request(
      `https://raw.githubusercontent.com/${repository}/${revision}/${encoded}`,
      { signal, redirect: 'error', headers: { 'User-Agent': 'Cohort' } },
    )
    if (!response.ok)
      throw new Error(
        `${path}: GitHub file download returned HTTP ${response.status}. Retry adding the Skill.`,
      )
    const content = await this.readBody(response, MAX_FILE_BYTES, path)
    const actual = gitBlobHash(content)
    if (actual !== blob.sha || content.length !== blob.size)
      throw new Error(`${path}: GitHub file content does not match the previewed revision.`)
    return content
  }

  async local(
    value: string,
    signal: AbortSignal,
    normalizeName = false,
    captureRevision = true,
  ): Promise<SkillPlan[]> {
    const root = await realpath(value)
    const plans: SkillPlan[] = []
    let visited = 0
    let totalBytes = 0
    let totalFiles = 0
    const read = async (path: string): Promise<{ content: Buffer; mode: number }> => {
      const canonical = await realpath(path)
      if (!isWithin(root, canonical)) throw new Error('A Skill file resolves outside its source.')
      const handle = await open(canonical, 'r')
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > MAX_FILE_BYTES)
          throw new Error(`${basename(path)} must be a regular file smaller than 4 MiB.`)
        const buffer = Buffer.alloc(info.size + 1)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
        if (bytesRead !== info.size) throw new Error('A Skill file changed while it was read.')
        totalBytes += bytesRead
        if (totalBytes > MAX_SKILL_SNAPSHOT_BYTES) throw new Error('Skill import exceeds 32 MiB.')
        return { content: buffer.subarray(0, bytesRead), mode: info.mode & 0o777 }
      } finally {
        await handle.close()
      }
    }
    const files = async (directory: string, base: string, depth: number): Promise<ImportFile[]> => {
      if (depth > 12) throw new Error('Skill directories exceed the maximum depth of 12.')
      if (depth > 0 && ++visited > MAX_SOURCE_DIRECTORIES)
        throw new Error('Choose a smaller Skill collection (maximum 5000 directories).')
      const result: ImportFile[] = []
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        signal.throwIfAborted()
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        if (entry.isSymbolicLink())
          throw new Error('Skills containing symbolic links are not imported.')
        const path = join(directory, entry.name)
        const name = relative(base, path).split(/[\\/]/).join('/')
        safePath(name)
        if (entry.isDirectory()) result.push(...(await files(path, base, depth + 1)))
        else if (entry.isFile()) {
          if (++totalFiles > MAX_SKILL_SNAPSHOT_FILES)
            throw new Error('The Skill snapshot exceeds 10000 files. Choose a smaller source.')
          result.push({ path: name, ...(await read(path)) })
        } else throw new Error(`Unsupported Skill file: ${name}`)
        if (result.length > MAX_IMPORT_FILES)
          throw new Error('A Skill contains more than 1000 files.')
      }
      return result
    }
    type RevisionContext = { root: string; reader?: ReturnType<typeof sourceRevisionReader> }
    const scan = async (
      directory: string,
      depth: number,
      revisionContext: RevisionContext,
    ): Promise<void> => {
      signal.throwIfAborted()
      if (depth > 8 || ++visited > MAX_SOURCE_DIRECTORIES)
        throw new Error('Choose a smaller Skill collection (maximum depth 8 and 5000 directories).')
      const entries = await readdir(directory, { withFileTypes: true })
      if (directory !== revisionContext.root && entries.some(({ name }) => name === '.git'))
        revisionContext = { root: directory }
      const skill = entries.find((entry) => entry.name === 'SKILL.md')
      if (skill) {
        if (!skill.isFile())
          throw new Error('SKILL.md must be a regular file, not a symbolic link.')
        const imported = await files(directory, directory, 0)
        let revision: string | undefined
        if (captureRevision) {
          revisionContext.reader ??= sourceRevisionReader(revisionContext.root, signal)
          revision = (await revisionContext.reader)?.(
            directory,
            new Map(imported.map((file) => [file.path, gitBlobHash(file.content!)])),
          )
        }
        const manifest = imported.find((file) => file.path === 'SKILL.md')!
        const warnings: string[] = []
        if (normalizeName) {
          const originalBytes = manifest.content!.length
          const original = manifest.content!.toString('utf8').replace(/^\uFEFF/, '')
          const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(original)
          if (match) {
            const document = parseDocument(match[1]!, { uniqueKeys: true })
            if (!document.errors.length && isMap(document.contents) && !document.has('name')) {
              document.set('name', basename(directory))
              manifest.content = Buffer.from(
                `---\n${document.toString()}---\n${original.slice(match[0].length)}`,
              )
              if (manifest.content.length > MAX_FILE_BYTES)
                throw new Error('The normalized Skill manifest exceeds 4 MiB.')
              totalBytes += manifest.content.length - originalBytes
              if (totalBytes > MAX_SKILL_SNAPSHOT_BYTES)
                throw new Error('The normalized Skill snapshot exceeds 32 MiB.')
              warnings.push(
                'A portable Skill name was added from its folder name. The original file stays unchanged.',
              )
            }
          }
        }
        const info = skillMetadata(manifest.content!, directory)
        plans.push({
          id: randomUUID(),
          ...info,
          source: { type: 'local', location: directory, ...(revision ? { revision } : {}) },
          relativeDirectory: relative(root, directory).split(/[\\/]/).join('/'),
          files: imported,
          ...(warnings.length ? { warnings } : {}),
        })
        return
      }
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        if (entry.isSymbolicLink())
          throw new Error('Skill collections must not contain symbolic links.')
        if (entry.isDirectory()) await scan(join(directory, entry.name), depth + 1, revisionContext)
      }
    }
    await scan(root, 0, { root })
    return plans
  }

  async remote(
    value: string,
    signal: AbortSignal,
    skill?: { ref: string; subdirectory: string },
  ): Promise<SkillPlan[]> {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'github.com' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error('Use a public https://github.com/owner/repository URL without credentials.')
    const parts = url.pathname.replace(/\/+$/, '').slice(1).split('/').map(decodeURIComponent)
    const [owner, repositoryName] = parts
    if (
      !owner ||
      !repositoryName ||
      !/^[A-Za-z0-9_.-]+$/.test(owner) ||
      !/^[A-Za-z0-9_.-]+$/.test(repositoryName) ||
      (parts.length > 2 && (parts[2] !== 'tree' || !parts[3]))
    )
      throw new Error('Use a GitHub repository or tree/branch/folder URL.')
    const repository = `${owner}/${repositoryName.replace(/\.git$/, '')}`
    const repo = z
      .object({ default_branch: z.string() })
      .parse(await this.github(repository, signal))
    const ref = skill?.ref ?? parts[3] ?? repo.default_branch
    const subdirectory = skill?.subdirectory ?? parts.slice(4).join('/')
    if (subdirectory) safePath(subdirectory)
    const commit = z
      .object({
        sha: z.string().regex(/^[a-f0-9]{40}$/),
        commit: z.object({ tree: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }) }),
      })
      .parse(await this.github(`${repository}/commits/${encodeURIComponent(ref)}`, signal))
    const tree = treeSchema.parse(
      await this.github(`${repository}/git/trees/${commit.commit.tree.sha}?recursive=1`, signal),
    )
    if (tree.truncated)
      throw new Error('The repository tree is too large. Use a smaller repository.')
    const treeFiles = tree.tree
      .map((file, order) => ({ file, order }))
      .filter(({ file }) => file.type !== 'tree')
      .sort((a, b) => (a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0))
    const manifests = tree.tree.filter(
      (file) =>
        file.type === 'blob' &&
        (file.path === 'SKILL.md' || file.path.endsWith('/SKILL.md')) &&
        (skill
          ? file.path === (subdirectory ? `${subdirectory}/SKILL.md` : 'SKILL.md')
          : !subdirectory || file.path.startsWith(`${subdirectory}/`)),
    )
    let size = 0
    let totalFiles = 0
    const drafts = manifests.map((manifest) => {
      signal.throwIfAborted()
      const base = manifest.path.slice(0, -'SKILL.md'.length)
      // Each Skill's descendants occupy a contiguous range in the sorted tree.
      let start = 0
      let end = treeFiles.length
      while (start < end) {
        const middle = Math.floor((start + end) / 2)
        if (treeFiles[middle]!.file.path < base) start = middle + 1
        else end = middle
      }
      const files: { file: ImportFile; order: number }[] = []
      const hash = createHash('sha256')
      for (let index = start; index < treeFiles.length; index++) {
        const { file, order } = treeFiles[index]!
        if (!file.path.startsWith(base)) break
        if (files.length === MAX_IMPORT_FILES)
          throw new Error('A Skill contains more than 1000 files.')
        if (++totalFiles > MAX_SKILL_SNAPSHOT_FILES)
          throw new Error('The Skill snapshot exceeds 10000 files. Choose a smaller source.')
        const path = file.path.slice(base.length)
        safePath(path)
        if (file.type !== 'blob' || !['100644', '100755'].includes(file.mode))
          throw new Error('Skills with symbolic links or submodules are not imported.')
        if (file.size === undefined || file.size > MAX_FILE_BYTES)
          throw new Error(`Skill file ${path} exceeds 4 MiB.`)
        size += file.size
        if (size > MAX_SKILL_SNAPSHOT_BYTES) throw new Error('Skill import exceeds 32 MiB.')
        const mode = file.mode === '100755' ? 0o755 : 0o644
        files.push({ file: { path, blob: { sha: file.sha, size: file.size }, mode }, order })
        hash.update(JSON.stringify([path, mode, file.sha, file.size]))
      }
      return {
        manifest,
        files: files.sort((a, b) => a.order - b.order).map(({ file }) => file),
        subdirectory: base.replace(/\/$/, ''),
        hash: hash.digest('hex'),
      }
    })
    const plans: SkillPlan[] = []
    for (let offset = 0; offset < drafts.length; offset += SKILL_DOWNLOAD_BATCH_SIZE) {
      signal.throwIfAborted()
      const batch = await Promise.allSettled(
        drafts
          .slice(offset, offset + SKILL_DOWNLOAD_BATCH_SIZE)
          .map(async (draft): Promise<SkillPlan> => {
            const manifest = draft.files.find((file) => file.path === 'SKILL.md')!
            const content = await this.remoteFile(
              repository,
              commit.sha,
              draft.manifest.path,
              manifest.blob!,
              signal,
            )
            manifest.content = content
            return {
              id: randomUUID(),
              ...skillMetadata(content, draft.manifest.path),
              repository,
              source: {
                type: 'github',
                location: `https://github.com/${repository}`,
                revision: commit.sha,
                ref,
                subdirectory: draft.subdirectory,
                skillContentHash: draft.hash,
              },
              files: draft.files,
            }
          }),
      )
      for (const result of batch) {
        if (result.status === 'rejected') throw result.reason
        plans.push(result.value)
      }
    }
    return plans
  }
}
