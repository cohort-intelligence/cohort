import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { hasErrorCode } from '../../projects/project-files'

const STALE_RUNTIME_TARGETS: readonly { parent: readonly string[]; prefix: string }[] = [
  { parent: ['claude'], prefix: 'connection-' },
  { parent: ['claude'], prefix: 'instructions-' },
  { parent: ['codex'], prefix: 'run-' },
  { parent: ['copilot'], prefix: 'connection-' },
  { parent: ['gemini'], prefix: 'session-' },
  { parent: ['cursor'], prefix: 'session-' },
  { parent: [], prefix: 'copilot-catalog-' },
]

export async function cleanupStaleRuntimeDirectories(directory: string): Promise<void> {
  await Promise.all(
    STALE_RUNTIME_TARGETS.map(async ({ parent, prefix }) => {
      const target = join(directory, ...parent)
      if (parent.length > 0) {
        try {
          const info = await lstat(target)
          if (!info.isDirectory() || info.isSymbolicLink()) return
        } catch (error) {
          if (hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')) return
          return
        }
      }
      let entries
      try {
        entries = await readdir(target, { withFileTypes: true })
      } catch (error) {
        if (hasErrorCode(error, 'ENOENT') || hasErrorCode(error, 'ENOTDIR')) return
        return
      }
      await Promise.all(
        entries
          .filter(
            (entry) =>
              entry.isDirectory() &&
              !entry.isSymbolicLink() &&
              entry.name.startsWith(prefix) &&
              entry.name.length > prefix.length,
          )
          .map((entry) =>
            rm(join(target, entry.name), { recursive: true, force: true }).catch(() => {}),
          ),
      )
    }),
  )
}
