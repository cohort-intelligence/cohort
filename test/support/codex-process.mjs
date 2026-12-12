import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const send = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`)
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const request = JSON.parse(line)
  switch (request.method) {
    case 'fixture/hang':
      break
    case 'fixture/descendant': {
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], {
        stdio: ['ignore', 'inherit', 'inherit'],
        // Bypass libuv's Windows kill-on-close job so the child can outlive its
        // parent with inherited stdio open, as it can with native Codex.
        detached: process.platform === 'win32',
        windowsHide: true,
      })
      if (request.params?.exitOnEof) input.once('close', () => process.exit(0))
      else setInterval(() => {}, 10_000)
      send({ id: request.id, result: { pid: child.pid, parentPid: process.pid } })
      break
    }
    case 'fixture/invalid':
      process.stdout.write('{not-json}\n')
      break
    case 'fixture/exit':
      process.stderr.write('Fixture process failed explicitly.\n', () => process.exit(2))
      break
    case 'fixture/duplicate':
      send({ id: 'native-request', method: 'item/tool/call', params: {} })
      send({ id: 'native-request', method: 'item/tool/call', params: {} })
      break
    case 'fixture/flood':
      for (let index = 0; index < 1025; index++)
        send({ method: 'fixture/notification', params: { index } })
      break
    case 'fixture/oversize':
      process.stdout.write('x'.repeat(request.params.bytes))
      break
    case 'fixture/unicode': {
      const message = Buffer.from(
        `${JSON.stringify({ method: 'fixture/notification', params: '\u4e2d\u6587' })}\n`,
      )
      const offset = message.indexOf(Buffer.from('\u4e2d')) + 1
      process.stdout.write(message.subarray(0, offset))
      setImmediate(() => {
        process.stdout.write(message.subarray(offset))
        send({ id: request.id, result: 'sent' })
      })
      break
    }
    default:
      if (request.method && request.id !== undefined)
        send({ id: request.id, result: request.params })
  }
})
