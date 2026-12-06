import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { CopilotClient } from '@github/copilot-sdk'
import { Codex } from '@openai/codex-sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { runtimeEnvironment } from '../../../src/main/agents/runtime/environment'
import { temporaryDirectory } from '../../support/project'

const require = createRequire(import.meta.url)

describe('installed SDK runtimes', () => {
  it('starts the bundled Copilot runtime matching the SDK without a model request', async () => {
    const directory = await temporaryDirectory()
    const manifest = z
      .object({ copilotCliVersion: z.string() })
      .parse(
        JSON.parse(
          await readFile(
            join(dirname(require.resolve('@github/copilot-sdk')), '..', '..', 'package.json'),
            'utf8',
          ),
        ),
      )
    const client = new CopilotClient({
      mode: 'empty',
      baseDirectory: directory,
      workingDirectory: directory,
      useLoggedInUser: false,
      env: runtimeEnvironment(),
      logLevel: 'error',
    })
    try {
      await client.start()
      const status = await client.getStatus()
      expect(status.version).toBe(manifest.copilotCliVersion)
      expect(status.protocolVersion).toBeGreaterThan(0)
    } finally {
      const errors = await client.stop()
      if (errors.length) await client.forceStop()
      expect(errors).toEqual([])
    }
  }, 60_000)

  it('loads Codex SDK and executes its bundled CLI offline', async () => {
    const directory = await temporaryDirectory()
    const sdk = new Codex({ env: { CODEX_HOME: directory } })
    expect(sdk.startThread({ workingDirectory: directory, skipGitRepoCheck: true }).id).toBeNull()
    const manifest = z
      .object({ version: z.string() })
      .parse(
        JSON.parse(
          await readFile(resolve('node_modules', '@openai', 'codex-sdk', 'package.json'), 'utf8'),
        ),
      )
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [require.resolve('@openai/codex/bin/codex.js'), '--version'],
      {
        cwd: directory,
        env: { ...process.env, CODEX_HOME: directory },
        timeout: 30_000,
        windowsHide: true,
      },
    )
    expect(stdout.trim()).toBe(`codex-cli ${manifest.version}`)
  })
})
