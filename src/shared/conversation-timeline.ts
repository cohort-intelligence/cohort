import type { Activity, Message } from './contracts'
import { INPUT_SOURCE } from './conversation-values'

export const INPUT_MESSAGE_ID_SEPARATOR = ':input:'

export function userInputId(message: Message): string | undefined {
  if (message.inputSource !== INPUT_SOURCE.user) return undefined
  const index = message.id.indexOf(INPUT_MESSAGE_ID_SEPARATOR)
  return index < 0 ? undefined : message.id.slice(index + INPUT_MESSAGE_ID_SEPARATOR.length)
}

export type ConversationEntry =
  | { kind: 'message'; item: Message }
  | { kind: 'activity'; item: Activity }

export function conversationTimeline(
  messages: readonly Message[],
  activities: readonly Activity[],
): ConversationEntry[] {
  return [
    ...messages.map((item): ConversationEntry => ({ kind: 'message', item })),
    ...activities.map((item): ConversationEntry => ({ kind: 'activity', item })),
  ].sort(
    (left, right) =>
      left.item.createdAt - right.item.createdAt ||
      (left.item.sequence ?? 0) - (right.item.sequence ?? 0),
  )
}

export function nextTimelineSequence(
  messages: readonly Message[],
  activities: readonly Activity[],
  relatedMessages: readonly Message[] = [],
): number {
  const relatedSequence = relatedMessages.reduce(
    (maximum, item) => Math.max(maximum, item.sequence ?? 0),
    0,
  )
  const messageSequence = messages.reduce(
    (maximum, item) => Math.max(maximum, item.sequence ?? 0),
    relatedSequence,
  )
  return (
    activities.reduce((maximum, item) => Math.max(maximum, item.sequence ?? 0), messageSequence) + 1
  )
}
