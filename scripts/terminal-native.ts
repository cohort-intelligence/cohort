import { chmod, stat } from 'node:fs/promises'
import { join } from 'node:path'

export async function prepareTerminalNative(
  directory: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): Promise<void> {
  if (platform !== 'darwin') return
  for (const nativeDirectory of [
    join(directory, 'build', 'Release'),
    join(directory, 'build', 'Debug'),
    join(directory, 'prebuilds', `${platform}-${arch}`),
  ]) {
    const helper = join(nativeDirectory, 'spawn-helper')
    let info
    try {
      info = await stat(helper)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue
      throw error
    }
    if (!info.isFile()) throw new Error(`Terminal spawn helper is not a file: ${helper}`)
    const mode = info.mode & 0o777
    if ((mode & 0o111) !== 0o111) await chmod(helper, mode | 0o111)
  }
}
