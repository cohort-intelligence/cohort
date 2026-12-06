import { createRef, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { projectFixture, memberFixture } from '../support/renderer'
import type { Discussion } from '../../src/shared/contracts'
import { renderConversationComposer } from '../../src/renderer/conversation/ConversationComposer'
import { renderConversationMessages } from '../../src/renderer/conversation/ConversationMessages'

function element(node: ReactNode) {
  if (!isValidElement<{ children?: ReactNode; className?: string }>(node))
    throw new Error('Expected a React element')
  return node
}

function children(node: ReactNode): ReactNode[] {
  const content = element(node).props.children
  return Array.isArray(content) ? content : [content]
}

describe('transparent renderer view boundaries', () => {
  it('retains message keys and scopes the composer to its project, discussion and recipient', () => {
    const project = projectFixture()
    const discussion: Discussion = {
      id: 'discussion',
      projectId: project.id,
      title: 'Discussion',
      titleSource: 'user',
      memberId: 'coordinator',
      createdAt: 1,
      updatedAt: 1,
      archived: false,
      contextFiles: ['file.ts'],
      status: 'idle',
      error: null,
      messages: [
        {
          id: 'message',
          role: 'user',
          memberId: null,
          recipientId: 'coordinator',
          inputSource: 'user',
          content: 'Hello',
          createdAt: 1,
          status: 'complete',
        },
      ],
    }
    const noop = (): void => {}
    const messages = renderConversationMessages({
      project,
      discussion,
      member: project.team.members[0],
      messages: discussion.messages,
      activities: [],
      messageArea: createRef(),
      rememberScroll: noop,
      openExternal: noop,
      openAgent: noop,
    })
    expect(element(messages).type).toBe('div')
    expect(element(messages).props.className).toBe('conversation-scroll')
    const conversation = children(messages)[0]
    const messageList = children(conversation)[1]
    expect(Array.isArray(messageList)).toBe(true)
    if (!Array.isArray(messageList)) throw new Error('Expected message list')
    expect(element(messageList[0]).key).toBe('message')

    const composerProps: Parameters<typeof renderConversationComposer>[0] = {
      project,
      discussion,
      member: project.team.members[0],
      run: undefined,
      authenticated: true,
      draft: '',
      pending: false,
      sending: false,
      composer: createRef(),
      changeDraft: noop,
      links: [],
      changeLinks: noop,
      send: async () => {},
      command: async () => true,
      setEvidence: noop,
    }
    const composer = renderConversationComposer(composerProps)
    expect(element(composer).type).toBe(
      element(renderConversationComposer({ ...composerProps, draft: 'Updated draft' })).type,
    )
    expect(element(composer).key).toBe(
      `${project.id}:${discussion.id}:${project.team.members[0]!.id}`,
    )
    expect(
      element(
        renderConversationComposer({
          ...composerProps,
          discussion: { ...discussion, id: 'another' },
        }),
      ).key,
    ).not.toBe(element(composer).key)
    const markup = renderToStaticMarkup(composer)
    expect(markup).toContain('class="composer-wrap"')
    expect(markup).toContain('aria-label="Add attachment"')
    expect(markup).toContain('title="Preview source file file.ts"')
    expect(markup).toContain('aria-label="Remove context file.ts"')
    expect(markup).not.toContain('class="composer-recipient"')
    expect(markup).toContain('aria-describedby="composer-send-guidance"')

    const multiAgentProject = {
      ...project,
      team: {
        ...project.team,
        members: [...project.team.members, memberFixture('reviewer', 'reviewer')],
      },
    }
    const multiAgentMarkup = renderToStaticMarkup(
      renderConversationComposer({
        ...composerProps,
        project: multiAgentProject,
        member: multiAgentProject.team.members[0],
      }),
    )
    expect(multiAgentMarkup).toContain('class="composer-recipient"')
    expect(multiAgentMarkup).toContain('To: <strong>Coordinator</strong>')
    expect(multiAgentMarkup).toMatch(/aria-describedby="[^"]+-recipient composer-send-guidance"/)

    const missingMemberMarkup = renderToStaticMarkup(
      renderConversationComposer({
        ...composerProps,
        member: undefined,
      }),
    )
    expect(missingMemberMarkup).toContain('class="composer-recipient"')
    expect(missingMemberMarkup).toContain('To: <strong>Choose an Agent</strong>')
  })
})
