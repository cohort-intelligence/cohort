import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { prepareTerminalNative } from './terminal-native'

const require = createRequire(import.meta.url)
const executable: string = require('electron')
const modulePath = require.resolve('node-pty')
await prepareTerminalNative(dirname(require.resolve('node-pty/package.json')))
execFileSync(
  executable,
  [
    '-e',
    `
const { spawn } = require(${JSON.stringify(modulePath)});
const windows = process.platform === 'win32';
const terminal = spawn(
  windows ? 'powershell.exe' : '/bin/sh',
  windows
    ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "Write-Output ('COHORT_' + 'PTY_READY')"]
    : ['-c', "printf 'COHORT_%s\\n' PTY_READY"],
  { name: 'xterm-256color', cols: 80, rows: 24, cwd: process.cwd(), env: process.env },
);
let output = '';
const timeout = setTimeout(() => {
  terminal.kill();
  console.error('Terminal native shell probe timed out.');
  process.exit(1);
}, 10_000);
terminal.onData(data => { output += data; });
terminal.onExit(({ exitCode }) => {
  clearTimeout(timeout);
  const ready = exitCode === 0 && output.includes('COHORT_PTY_READY');
  if (ready) console.log('Terminal native shell ready.');
  else console.error('Terminal native shell probe failed:', { exitCode, output });
  setImmediate(() => process.exit(ready ? 0 : 1));
});
`,
  ],
  {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
    windowsHide: true,
    timeout: 15_000,
  },
)
