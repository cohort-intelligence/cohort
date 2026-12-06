const { writeFileSync } = require('node:fs')
const { spawn } = require('node-pty')

const destination = process.argv[2]
if (!destination) throw new Error('Provide the probe result path.')
let result = { status: 'starting' }
const save = (next) => {
  result = { ...result, ...next }
  writeFileSync(destination, JSON.stringify(result))
}
process.on('exit', (code) => save({ parentExit: code }))
process.on('uncaughtException', (error) => {
  save({ status: 'failed', message: error.message })
  process.exitCode = 1
})

const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh'
const terminal = spawn(shell, process.platform === 'win32' ? ['-NoLogo', '-NoProfile'] : [], {
  cwd: process.cwd(),
  cols: 80,
  rows: 24,
  name: 'xterm-256color',
  env: process.env,
})
save({ status: 'spawned', pid: terminal.pid, electron: process.versions.electron })
let output = ''
const timeout = setTimeout(() => {
  save({ status: 'failed', message: 'PTY timed out', output })
  terminal.kill()
  process.exitCode = 1
}, 15_000)
terminal.onData((data) => {
  output += data
})
terminal.onExit(({ exitCode }) => {
  clearTimeout(timeout)
  const ready = output.includes('COHORT_PTY_READY')
  save({ status: ready && exitCode === 0 ? 'passed' : 'failed', ready, exitCode, output })
  setImmediate(() => process.exit(ready && exitCode === 0 ? 0 : 1))
})
setTimeout(
  () =>
    terminal.write(
      process.platform === 'win32'
        ? "Write-Output ('COHORT_' + 'PTY_READY'); exit\r"
        : "printf 'COHORT_%s\\n' PTY_READY; exit\r",
    ),
  500,
)
