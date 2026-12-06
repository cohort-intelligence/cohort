import type { AgentImage, AgentModel, AgentRequest } from './interfaces/runtime'

export function requestImages(
  request: AgentRequest,
  models: AgentModel[],
  replay: boolean,
): AgentImage[] {
  const attachments = [
    ...(replay ? (request.historyAttachments ?? []) : []),
    ...(request.attachments ?? []),
  ]
  if (!attachments.length) return attachments
  const capabilities = models.find((entry) => entry.id === request.agent.model)
  if (capabilities?.supportsVision === false)
    throw new Error(
      `The model "${request.agent.model}" does not support images. Choose a vision-capable model; your images are retained.`,
    )
  if (capabilities?.maxImages !== undefined && attachments.length > capabilities.maxImages)
    throw new Error(
      `The model accepts at most ${capabilities.maxImages} images, including replayed history. Remove images or start a new discussion.`,
    )
  for (const attachment of attachments) {
    if (attachment.type !== 'blob')
      throw new Error('Image inputs must be explicitly imported attachments.')
    if (
      capabilities?.imageMediaTypes &&
      !capabilities.imageMediaTypes.includes(attachment.mimeType)
    )
      throw new Error(`The model does not accept ${attachment.mimeType} images.`)
    if (
      capabilities?.maxImageBytes !== undefined &&
      Buffer.byteLength(attachment.data, 'base64') > capabilities.maxImageBytes
    )
      throw new Error(
        `The image "${attachment.displayName ?? 'image'}" exceeds the selected model's image size limit.`,
      )
  }
  return attachments
}
