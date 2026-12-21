import { join, resolve } from 'node:path'
import { z } from 'zod'
import { SETTINGS_FILENAME } from '../../shared/brand'
import { PERSONAL_SPACE_ID } from '../../shared/personal'
import type { NativeModelProviderKind } from '../../shared/model-provider'

const storageId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/)
const toolScope = z.object({ projectId: storageId, discussionId: storageId.optional() }).strict()

export function globalSettingsPath(directory: string): string {
  return join(resolve(directory), SETTINGS_FILENAME)
}

export function toolSessionId(projectId: string, discussionId: string): string {
  return JSON.stringify(toolScope.parse({ projectId, discussionId }))
}

export function toolProjectId(projectId: string): string {
  return JSON.stringify(toolScope.parse({ projectId }))
}

export class StoragePaths {
  readonly root: string

  constructor(root: string) {
    this.root = resolve(root)
  }

  modelAccount(provider: NativeModelProviderKind): string {
    return join(this.root, 'model-accounts', provider)
  }

  repository(repositoryId: string): string {
    if (repositoryId === PERSONAL_SPACE_ID) return join(this.root, 'personal')
    return join(this.root, 'repositories', storageId.parse(repositoryId))
  }

  repositoryMetadata(repositoryId: string): string {
    return join(
      this.repository(repositoryId),
      repositoryId === PERSONAL_SPACE_ID ? 'space.json' : 'repo.json',
    )
  }

  team(repositoryId: string): string {
    return join(this.repository(repositoryId), 'team.yaml')
  }

  discussion(repositoryId: string, discussionId: string): string {
    return join(this.repository(repositoryId), 'sessions', storageId.parse(discussionId))
  }

  discussionScratch(repositoryId: string, discussionId: string): string {
    const id = storageId.parse(discussionId)
    if (repositoryId === PERSONAL_SPACE_ID) return join(this.root, 'scratch', 'personal', id)
    return join(this.root, 'scratch', 'repositories', storageId.parse(repositoryId), id)
  }

  history(repositoryId: string, discussionId: string): string {
    return join(this.discussion(repositoryId, discussionId), 'history.json')
  }

  session(sessionId: string): string {
    const scope = toolScope.parse(JSON.parse(sessionId))
    return scope.discussionId
      ? this.discussion(scope.projectId, scope.discussionId)
      : this.repository(scope.projectId)
  }

  sessionScratch(sessionId: string): string {
    const scope = toolScope.parse(JSON.parse(sessionId))
    if (!scope.discussionId) throw new Error('Session scratch storage requires a discussion scope.')
    return this.discussionScratch(scope.projectId, scope.discussionId)
  }

  attachments(sessionId: string): string {
    return join(this.session(sessionId), 'attachments')
  }

  toolResults(sessionId: string): string {
    return join(this.session(sessionId), 'tool-results')
  }

  toolResult(sessionId: string, resultId: string): string {
    if (!/^[a-f0-9-]{36}$/.test(resultId)) throw new Error('Invalid tool result ID.')
    return join(this.toolResults(sessionId), resultId)
  }

  toolGrants(sessionId: string): string {
    return join(this.session(sessionId), 'tool-grants.json')
  }
}
