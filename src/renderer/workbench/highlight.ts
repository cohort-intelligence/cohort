import { WORKBENCH_LIMITS } from '../../shared/workbench'

export type HighlightNode =
  | { type: 'text'; value: string }
  | { type: 'token'; classes: string[]; children: HighlightNode[] }

export type HighlightResult =
  | { nodes: HighlightNode[]; error: null }
  | { nodes: null; error: string }

const languages: Record<string, { grammar: string; label: string }> = {
  js: { grammar: 'javascript', label: 'JavaScript' },
  jsx: { grammar: 'javascript', label: 'JSX' },
  cjs: { grammar: 'javascript', label: 'JavaScript' },
  mjs: { grammar: 'javascript', label: 'JavaScript' },
  ts: { grammar: 'typescript', label: 'TypeScript' },
  tsx: { grammar: 'typescript', label: 'TSX' },
  mts: { grammar: 'typescript', label: 'TypeScript' },
  cts: { grammar: 'typescript', label: 'TypeScript' },
  json: { grammar: 'json', label: 'JSON' },
  jsonc: { grammar: 'json', label: 'JSON' },
  css: { grammar: 'css', label: 'CSS' },
  html: { grammar: 'xml', label: 'HTML' },
  htm: { grammar: 'xml', label: 'HTML' },
  xml: { grammar: 'xml', label: 'XML' },
  svg: { grammar: 'xml', label: 'SVG' },
  md: { grammar: 'markdown', label: 'Markdown' },
  markdown: { grammar: 'markdown', label: 'Markdown' },
  yaml: { grammar: 'yaml', label: 'YAML' },
  yml: { grammar: 'yaml', label: 'YAML' },
  py: { grammar: 'python', label: 'Python' },
  sh: { grammar: 'bash', label: 'Shell' },
  bash: { grammar: 'bash', label: 'Shell' },
  zsh: { grammar: 'bash', label: 'Shell' },
  ps1: { grammar: 'powershell', label: 'PowerShell' },
  psm1: { grammar: 'powershell', label: 'PowerShell' },
  psd1: { grammar: 'powershell', label: 'PowerShell' },
}

export function fileSyntax(path: string) {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() ?? ''
  const dot = name.lastIndexOf('.')
  const extension = ['.bashrc', '.zshrc', '.profile', '.bash_profile'].includes(name)
    ? 'sh'
    : dot > 0
      ? name.slice(dot + 1)
      : ''
  return Object.hasOwn(languages, extension) ? languages[extension]! : null
}

export function highlightEligibility(content: string): string | null {
  if (new TextEncoder().encode(content).byteLength > WORKBENCH_LIMITS.highlightBytes)
    return 'Plain text: this file exceeds the 256 KiB syntax-highlighting limit. The complete file is shown.'
  if (content.split('\n').length > WORKBENCH_LIMITS.highlightLines)
    return 'Plain text: this file exceeds the 5,000-line syntax-highlighting limit. The complete file is shown.'
  return null
}
