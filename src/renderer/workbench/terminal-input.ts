import { TERMINAL_LIMITS } from '../../shared/terminal'

export function terminalInputChunks(data: string): string[] {
  const chunks: string[] = []
  for (let start = 0; start < data.length; ) {
    let end = Math.min(start + TERMINAL_LIMITS.chunkBytes / 4, data.length)
    if (end < data.length && /[\ud800-\udbff]/.test(data[end - 1]!)) end--
    chunks.push(data.slice(start, end))
    start = end
  }
  return chunks
}
