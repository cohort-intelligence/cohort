import { chmod, mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readGitSnapshot } from '../../../src/main/projects/git-diffs'
import { readGitRemoteTargets, sendGitBranch } from '../../../src/main/projects/git-remote'
import * as transport from '../../../src/main/projects/git-transport'
import type { GitRemoteBranch } from '../../../src/shared/git-remote'
import type { WorkbenchContext } from '../../../src/shared/workbench'
import { makeRepository, temporaryDirectory, testGit } from '../../support/project'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture(linked = false) {
  const home = await temporaryDirectory()
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('XDG_CONFIG_HOME', home)
  const root = await realpath(await makeRepository())
  const checkout = linked ? join(await temporaryDirectory(), 'review-worktree') : root
  if (linked) await testGit(root, 'worktree', 'add', '--quiet', '-b', 'feature/review', checkout)
  else await testGit(root, 'switch', '-c', 'feature/review')
  const directory = await realpath(checkout)
  const bare = join(await temporaryDirectory(), 'Delivery repository.git')
  await mkdir(bare)
  await testGit(directory, 'init', '--bare', '--quiet', bare)
  await testGit(directory, 'remote', 'add', 'delivery', bare)
  await testGit(directory, 'config', 'user.name', 'Git Diffs Tests')
  await testGit(directory, 'config', 'user.email', 'git-diffs@example.invalid')
  const context: WorkbenchContext = {
    directory,
    scope: { projectId: 'project', sourceId: 'source', directoryKey: 'directory' },
  }
  const ref = 'refs/heads/feature/review'
  const git = (...args: string[]) => testGit(directory, ...args)
  const inspectRemote = (...args: string[]) => git(`--git-dir=${bare}`, ...args)
  const branch = async (action: GitRemoteBranch['action'] = 'publish') => ({
    action,
    branch: 'feature/review',
    head: await git('rev-parse', 'HEAD'),
  })
  const request = async (action: GitRemoteBranch['action'] = 'publish') => {
    const intent = await branch(action)
    const plan = await readGitRemoteTargets(context, intent)
    if (plan.status !== 'resolved') throw new Error('Expected Git to resolve the remote.')
    if (plan.target.unavailable) throw new Error(plan.target.unavailable)
    return { ...intent, targetId: plan.target.id }
  }
  return { context, git, bare, ref, inspectRemote, branch, request, root, home }
}

describe('scoped Git branch publication', () => {
  it('uses Git remote precedence for an unpublished branch and asks only without a default', async () => {
    const { context, git, bare, branch, home } = await fixture()
    const intent = await branch()
    const plan = () => readGitRemoteTargets(context, intent)
    const resolved = (remote: string) => ({ status: 'resolved', target: { remote } })

    await expect(plan()).resolves.toMatchObject(resolved('delivery'))
    await git('remote', 'add', 'mirror', bare)
    await expect(plan()).resolves.toMatchObject({
      status: 'choose',
      targets: [{ remote: 'delivery' }, { remote: 'mirror' }],
    })
    await git('remote', 'add', 'origin', bare)
    await expect(plan()).resolves.toMatchObject(resolved('origin'))
    await git('config', 'branch.feature/review.remote', 'delivery')
    await expect(plan()).resolves.toMatchObject(resolved('delivery'))
    await writeFile(join(home, '.gitconfig'), '[remote]\n\tpushDefault = mirror\n')
    await expect(plan()).resolves.toMatchObject(resolved('mirror'))
    await git('config', 'branch.feature/review.pushRemote', 'origin')
    await expect(plan()).resolves.toMatchObject(resolved('origin'))
  })

  it('pushes to a configured push remote without overwriting a different fetch upstream', async () => {
    const { context, git, inspectRemote, ref, branch, request } = await fixture()
    await expect(sendGitBranch(context, await request(), () => {})).resolves.toEqual({
      status: 'done',
    })
    const upstreamHead = await inspectRemote('rev-parse', ref)
    const mirror = join(await temporaryDirectory(), 'mirror.git')
    await git('init', '--bare', '--quiet', mirror)
    await git('remote', 'add', 'mirror', mirror)
    await git('config', 'remote.pushDefault', 'mirror')
    await git('commit', '--allow-empty', '-m', 'Commit for the push remote')
    await expect(readGitRemoteTargets(context, await branch('push'))).resolves.toMatchObject({
      status: 'resolved',
      target: { remote: 'mirror', branch: 'feature/review' },
    })
    const send = await request('push')
    await expect(sendGitBranch(context, send, () => {})).resolves.toEqual({ status: 'done' })
    expect(await git(`--git-dir=${mirror}`, 'rev-parse', ref)).toBe(send.head)
    expect(await inspectRemote('rev-parse', ref)).toBe(upstreamHead)
    expect(await git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('delivery/feature/review')
  })

  it('rejects a stale default and keeps a custom push mapping in Terminal', async () => {
    const { context, git, bare, branch, request } = await fixture()
    await git('remote', 'add', 'origin', bare)
    const old = await request()
    await git('config', 'remote.pushDefault', 'delivery')
    const transportSpy = vi.spyOn(transport, 'withGitTransport')
    await expect(sendGitBranch(context, old, () => {})).resolves.toMatchObject({
      status: 'failed',
      recovery: 'refresh',
    })
    expect(transportSpy).not.toHaveBeenCalled()
    await git('config', 'remote.delivery.push', 'refs/heads/feature/review:refs/heads/other')
    await expect(readGitRemoteTargets(context, await branch())).resolves.toMatchObject({
      status: 'resolved',
      target: { remote: 'delivery', unavailable: expect.stringContaining('custom push mapping') },
    })
  })

  it('sends one committed ref to the confirmed push URL, skips local hooks, and establishes tracking', async () => {
    const { context, git, bare, ref, inspectRemote, request, root } = await fixture(true)
    const fetch = join(await temporaryDirectory(), 'fetch.git')
    await git('init', '--bare', '--quiet', fetch)
    await git('remote', 'set-url', 'delivery', fetch)
    await git('remote', 'set-url', '--push', 'delivery', bare)
    const hooks = join(root, '.git', 'test-push-hooks')
    await mkdir(hooks)
    await writeFile(join(hooks, 'pre-push'), '#!/bin/sh\nexit 1\n')
    await chmod(join(hooks, 'pre-push'), 0o755)
    await git('config', 'core.hooksPath', hooks)
    await git('config', 'push.followTags', 'true')
    await git('tag', '-a', 'do-not-push', '-m', 'Local tag')
    await writeFile(join(context.directory, 'feature.ts'), 'staged only\n')
    await git('add', '--', 'feature.ts')
    await writeFile(join(context.directory, 'feature.ts'), 'not staged yet\n')

    const publish = await request()
    await expect(sendGitBranch(context, publish, () => {})).resolves.toEqual({ status: 'done' })
    expect(await inspectRemote('for-each-ref', '--format=%(refname)')).toBe(ref)
    expect(await inspectRemote('show', `${ref}:feature.ts`)).toBe('export const status = "open"')
    expect(await git(`--git-dir=${fetch}`, 'for-each-ref', '--format=%(refname)')).toBe('')
    expect(await git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('delivery/feature/review')
    expect(await testGit(root, 'branch', '--show-current')).toBe('main')
    expect(await testGit(root, 'diff', '--cached', '--name-only')).toBe('')
    expect(await readGitSnapshot(context)).toMatchObject({
      upstream: { name: 'delivery/feature/review', ahead: 0, behind: 0 },
      staged: [{ path: 'feature.ts' }],
      changes: [{ path: 'feature.ts' }],
    })
  })

  it('uses the upstream branch name and preserves a divergent remote branch without forcing', async () => {
    const { context, git, inspectRemote, request } = await fixture()
    await sendGitBranch(context, await request(), () => {})
    const ref = 'refs/heads/review-server'
    await git('push', 'delivery', `HEAD:${ref}`)
    await git('branch', '--set-upstream-to=delivery/review-server')
    await git('commit', '--allow-empty', '-m', 'First local commit')
    const sent = await request('push')
    await expect(sendGitBranch(context, sent, () => {})).resolves.toEqual({ status: 'done' })
    expect(await inspectRemote('rev-parse', ref)).toBe(sent.head)

    await git('switch', '-c', 'server-side', sent.head)
    await git('commit', '--allow-empty', '-m', 'Remote-only commit')
    const remoteHead = await git('rev-parse', 'HEAD')
    await git('push', 'delivery', `${remoteHead}:${ref}`)
    await git('switch', 'feature/review')
    await git('commit', '--allow-empty', '-m', 'Local-only commit')
    await expect(sendGitBranch(context, await request('push'), () => {})).resolves.toMatchObject({
      status: 'failed',
      recovery: 'terminal',
      message: expect.stringContaining('Sync it in Terminal'),
    })
    expect(await inspectRemote('rev-parse', ref)).toBe(remoteHead)
  })

  it('refuses a changed destination or HEAD before opening a transport', async () => {
    const { context, git, inspectRemote, request } = await fixture()
    const branch = await request()
    const transportSpy = vi.spyOn(transport, 'withGitTransport')
    await git('remote', 'set-url', '--push', 'delivery', join(context.directory, 'replacement.git'))
    await expect(sendGitBranch(context, branch, () => {})).resolves.toMatchObject({
      status: 'failed',
      recovery: 'refresh',
    })
    const currentTarget = await request()
    await git('commit', '--allow-empty', '-m', 'Changed HEAD')
    await expect(sendGitBranch(context, currentTarget, () => {})).resolves.toMatchObject({
      status: 'failed',
      recovery: 'refresh',
    })
    expect(transportSpy).not.toHaveBeenCalled()
    expect(await inspectRemote('for-each-ref', '--format=%(refname)')).toBe('')
  })

  it.each([true, false])(
    'reconciles an unconfirmed push against the actual remote (delivered: %s)',
    async (delivered) => {
      const { context, git, ref, inspectRemote, request } = await fixture()
      const original = transport.withGitTransport
      const calls: string[] = []
      vi.spyOn(transport, 'withGitTransport').mockImplementation((url, objects, head, use) =>
        original(url, objects, head, (run, alias) =>
          use((args) => {
            calls.push(args[0]!)
            if (args[0] !== 'push') return run(args)
            const send = delivered
              ? run(args)
              : Promise.resolve({ code: null, stdout: '', stderr: '', interrupted: true })
            return send.then((result) => ({ ...result, interrupted: true }))
          }, alias),
        ),
      )
      const branch = await request()
      const uncertain = await sendGitBranch(context, branch, () => {})
      expect(uncertain).toMatchObject({ status: 'unconfirmed', previousHead: null })
      expect(await git('config', '--get-regexp', '^branch\\..*\\.remote$').catch(() => '')).toBe('')
      const checked = await sendGitBranch(
        context,
        { ...branch, check: { previousHead: null } },
        () => {},
      )
      if (delivered) {
        expect(checked).toEqual({ status: 'done' })
        expect(await inspectRemote('rev-parse', ref)).toBe(branch.head)
        expect(await git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe(
          'delivery/feature/review',
        )
      } else {
        expect(checked).toMatchObject({ status: 'failed', recovery: 'retry' })
        expect(await inspectRemote('for-each-ref', '--format=%(refname)')).toBe('')
      }
      expect(calls).toEqual(['ls-remote', 'push', 'ls-remote'])
    },
  )
})
