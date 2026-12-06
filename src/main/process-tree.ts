import { execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export async function terminateProcessTree(child: ChildProcess): Promise<void> {
  if (!child.pid) return
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return
    try {
      await execute('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) throw error
    }
  } else {
    try {
      // Descendants can retain output pipes after the process-group leader exits.
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if (
        !(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH')
      )
        throw error
    }
  }
}
