import type { Message } from '../../shared/contracts'
import { MESSAGE_ROLE, MESSAGE_STATUS } from '../../shared/conversation-values'

export function isMessageVisible(message: Message): boolean {
  return (
    message.role !== MESSAGE_ROLE.assistant ||
    message.status !== MESSAGE_STATUS.complete ||
    message.content.trim().length > 0 ||
    Boolean(message.attachments?.length)
  )
}
