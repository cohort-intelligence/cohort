import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../../support/project'
import { agentRequest } from '../../../support/agent-runtime'
import { resolveAgentPlugins } from '../../../../src/main/agents/runtime/plugins'

describe('SDK-independent Plugin binding', () => {
  it('loads relative skills from the actual workspace and changes identity when skill contents change', async () => {
    const directory = await temporaryDirectory()
    const skills = join(directory, 'skills')
    await mkdir(skills)
    await writeFile(join(skills, 'SKILL.md'), 'Initial trusted instructions')
    const request = agentRequest({
      directory,
      plugins: [{ id: 'skill', name: 'Skill', type: 'skill', enabled: true, directory: 'skills' }],
    })
    const first = await resolveAgentPlugins(request)
    expect(first.skillDirectories).toEqual([skills])
    await writeFile(join(skills, 'SKILL.md'), 'Updated trusted instructions')
    expect((await resolveAgentPlugins(request)).skillState).not.toEqual(first.skillState)
  })

  it('reports blocked MCP assignments without starting them or resolving credentials in read-only mode', async () => {
    const result = await resolveAgentPlugins(
      agentRequest({
        plugins: [
          {
            id: 'external',
            name: 'External',
            type: 'mcp',
            enabled: true,
            transport: 'stdio',
            command: 'node',
            args: ['server.js'],
            url: '',
            environment: ['COHORT_MISSING_PLUGIN_CREDENTIAL'],
          },
        ],
      }),
    )
    expect(result.mcpServers).toEqual({})
    expect(result.blocked).toEqual([
      {
        pluginId: 'external',
        message: expect.stringContaining('disabled by the read-only policy'),
      },
    ])
  })

  it('passes only declared environment names and the actual execution directory to stdio Plugins', async () => {
    vi.stubEnv('COHORT_PLUGIN_DECLARED', 'not-a-real-token')
    vi.stubEnv('COHORT_PLUGIN_UNDECLARED', 'must-not-be-forwarded')
    try {
      const result = await resolveAgentPlugins(
        agentRequest({
          directory: '/selected/worktree',
          access: { readOnly: false, scope: [], allowedHostTools: [] },
          plugins: [
            {
              id: 'external',
              name: 'External',
              type: 'mcp',
              enabled: true,
              transport: 'stdio',
              command: 'node',
              args: ['server.js'],
              url: '',
              environment: ['COHORT_PLUGIN_DECLARED'],
            },
          ],
        }),
      )
      expect(result.mcpServers.external).toEqual({
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { COHORT_PLUGIN_DECLARED: 'not-a-real-token' },
        workingDirectory: '/selected/worktree',
      })
      expect(result.blocked).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('fails explicitly for missing environment variables, missing skills and duplicate Plugin ids', async () => {
    const plugin = {
      id: 'external',
      name: 'External',
      type: 'mcp' as const,
      enabled: true,
      transport: 'stdio' as const,
      command: 'node',
      args: [],
      url: '',
      environment: ['COHORT_MISSING_PLUGIN_CREDENTIAL'],
    }
    await expect(
      resolveAgentPlugins(
        agentRequest({
          access: { readOnly: false, scope: [], allowedHostTools: [] },
          plugins: [plugin],
        }),
      ),
    ).rejects.toThrow('requires environment variable')
    await expect(
      resolveAgentPlugins(
        agentRequest({
          directory: await temporaryDirectory(),
          plugins: [
            { id: 'missing', name: 'Missing', type: 'skill', enabled: true, directory: 'absent' },
          ],
        }),
      ),
    ).rejects.toThrow('ENOENT')
    await expect(resolveAgentPlugins(agentRequest({ plugins: [plugin, plugin] }))).rejects.toThrow(
      'Duplicate Agent Plugin',
    )
  })

  it('binds HTTP Plugins and excludes explicitly disabled assignments', async () => {
    const request = agentRequest({
      access: { readOnly: false, scope: [], allowedHostTools: [] },
      plugins: [
        {
          id: 'http',
          name: 'Remote',
          type: 'mcp',
          enabled: true,
          transport: 'http',
          command: '',
          args: [],
          url: 'https://example.invalid/mcp',
          environment: [],
        },
        {
          id: 'disabled',
          name: 'Disabled',
          type: 'skill',
          enabled: false,
          directory: 'absent',
        },
      ],
    })
    expect(await resolveAgentPlugins(request)).toMatchObject({
      skillDirectories: [],
      mcpServers: { http: { type: 'http', url: 'https://example.invalid/mcp' } },
      blocked: [],
    })
  })
})
