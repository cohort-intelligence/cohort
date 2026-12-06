import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fileSyntax,
  highlightEligibility,
  type HighlightNode,
  type HighlightResult,
} from '../../../src/renderer/workbench/highlight'

afterEach(() => vi.unstubAllGlobals())

function text(nodes: HighlightNode[]): string {
  return nodes.map((node) => (node.type === 'text' ? node.value : text(node.children))).join('')
}

async function highlighter() {
  vi.resetModules()
  const worker: {
    onmessage: ((event: { data: { language: string; content: string } }) => void) | null
    postMessage: ReturnType<typeof vi.fn<(result: HighlightResult) => void>>
  } = { onmessage: null, postMessage: vi.fn() }
  vi.stubGlobal('self', worker)
  await import('../../../src/renderer/workbench/highlight.worker')
  return (language: string, content: string): HighlightResult => {
    worker.onmessage!({ data: { language, content } })
    return worker.postMessage.mock.calls.at(-1)![0]
  }
}

describe('bounded local syntax highlighting', () => {
  it('uses exact UTF-8 byte and line thresholds, without reducing the preview content', () => {
    expect(highlightEligibility('x'.repeat(256 * 1024))).toBeNull()
    expect(highlightEligibility('x'.repeat(256 * 1024 + 1))).toContain('256 KiB')
    expect(highlightEligibility('界'.repeat(Math.floor((256 * 1024) / 3)))).toBeNull()
    expect(highlightEligibility('界'.repeat(Math.floor((256 * 1024) / 3) + 1))).toContain('256 KiB')
    expect(highlightEligibility('\n'.repeat(4_999))).toBeNull()
    expect(highlightEligibility('\n'.repeat(5_000))).toContain('5,000-line')
  })

  it('recognizes required file types and explicitly leaves unknown names as plain text', () => {
    for (const extension of [
      'js',
      'jsx',
      'ts',
      'tsx',
      'json',
      'css',
      'html',
      'xml',
      'md',
      'yaml',
      'py',
      'sh',
      'ps1',
    ])
      expect(fileSyntax(`file.${extension}`)).not.toBeNull()
    expect(fileSyntax('file.TSX')?.grammar).toBe('typescript')
    expect(fileSyntax('README')).toBeNull()
    expect(fileSyntax('constructor')).toBeNull()
    expect(fileSyntax('file.unknown')).toBeNull()
    expect(fileSyntax('sh')).toBeNull()
    expect(fileSyntax('json')).toBeNull()
    expect(fileSyntax('directory.ts/README')).toBeNull()
    expect(fileSyntax('directory.json\\file.PS1')?.grammar).toBe('powershell')
    for (const name of ['.bashrc', '.zshrc', '.profile', '.bash_profile'])
      expect(fileSyntax(`config/${name}`)?.grammar).toBe('bash')
  })

  it('produces safe token trees for every required grammar, preserving the original text exactly', async () => {
    const highlight = await highlighter()
    for (const [language, content] of [
      ['javascript', 'export const value = <div>safe</div>\n'],
      ['typescript', '\t const text: string = "文件 🙂";  \r\n\r\n'],
      ['json', '{"value": true}\n'],
      ['css', 'body { color: red; }\n'],
      ['xml', '<script>globalThis.sourceExecuted = true</script>\n'],
      ['markdown', '# Title\n**Bold**\n'],
      ['yaml', 'name: fixture\n'],
      ['python', 'def hello():\n    return "world"\n'],
      ['bash', 'echo "$HOME"\n'],
      ['powershell', 'Write-Output "hello"\n'],
    ]) {
      const result = highlight(language!, content!)
      expect(result.error).toBeNull()
      expect(result.nodes?.some((node) => node.type === 'token')).toBe(true)
      expect(text(result.nodes!)).toBe(content)
    }
    expect(Reflect.get(globalThis, 'sourceExecuted')).toBeUndefined()
  })

  it('distinguishes a highlight failure from a successfully rendered empty file', async () => {
    const highlight = await highlighter()
    expect(highlight('missing-grammar', 'source')).toMatchObject({
      nodes: null,
      error: expect.stringContaining('Syntax highlighting failed'),
    })
    const empty = highlight('typescript', '')
    expect(empty.error).toBeNull()
    expect(text(empty.nodes!)).toBe('')
  })
})
