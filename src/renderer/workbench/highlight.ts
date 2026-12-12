import { WORKBENCH_LIMITS } from '../../shared/workbench'

export interface SyntaxSpec {
  grammar: string
  label: string
}

export interface CodeFenceSyntax {
  grammar: string | null
  label: string
}

export type HighlightNode =
  | { type: 'text'; value: string }
  | { type: 'token'; classes: string[]; children: HighlightNode[] }

export type HighlightResult =
  | { nodes: HighlightNode[]; error: null }
  | { nodes: null; error: string }

export interface HighlightWorkerRequest {
  id?: number
  language: string
  content: string
}

export type HighlightWorkerResponse = HighlightResult & { id?: number }

const languages: Record<string, SyntaxSpec> = {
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
  scss: { grammar: 'scss', label: 'SCSS' },
  less: { grammar: 'less', label: 'Less' },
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
  bat: { grammar: 'dos', label: 'Batch' },
  cmd: { grammar: 'dos', label: 'Batch' },
  c: { grammar: 'c', label: 'C' },
  h: { grammar: 'c', label: 'C' },
  cpp: { grammar: 'cpp', label: 'C++' },
  cc: { grammar: 'cpp', label: 'C++' },
  cxx: { grammar: 'cpp', label: 'C++' },
  hpp: { grammar: 'cpp', label: 'C++' },
  hh: { grammar: 'cpp', label: 'C++' },
  cs: { grammar: 'csharp', label: 'C#' },
  go: { grammar: 'go', label: 'Go' },
  rs: { grammar: 'rust', label: 'Rust' },
  java: { grammar: 'java', label: 'Java' },
  kt: { grammar: 'kotlin', label: 'Kotlin' },
  kts: { grammar: 'kotlin', label: 'Kotlin' },
  swift: { grammar: 'swift', label: 'Swift' },
  m: { grammar: 'objectivec', label: 'Objective-C' },
  mm: { grammar: 'objectivec', label: 'Objective-C' },
  rb: { grammar: 'ruby', label: 'Ruby' },
  php: { grammar: 'php', label: 'PHP' },
  sql: { grammar: 'sql', label: 'SQL' },
  diff: { grammar: 'diff', label: 'Diff' },
  patch: { grammar: 'diff', label: 'Diff' },
  toml: { grammar: 'ini', label: 'TOML' },
  ini: { grammar: 'ini', label: 'INI' },
  graphql: { grammar: 'graphql', label: 'GraphQL' },
  gql: { grammar: 'graphql', label: 'GraphQL' },
  lua: { grammar: 'lua', label: 'Lua' },
  pl: { grammar: 'perl', label: 'Perl' },
  r: { grammar: 'r', label: 'R' },
  scala: { grammar: 'scala', label: 'Scala' },
  dart: { grammar: 'dart', label: 'Dart' },
  ex: { grammar: 'elixir', label: 'Elixir' },
  exs: { grammar: 'elixir', label: 'Elixir' },
  hs: { grammar: 'haskell', label: 'Haskell' },
  proto: { grammar: 'protobuf', label: 'Protobuf' },
  groovy: { grammar: 'groovy', label: 'Groovy' },
  gradle: { grammar: 'groovy', label: 'Gradle' },
  tex: { grammar: 'latex', label: 'LaTeX' },
  cmake: { grammar: 'cmake', label: 'CMake' },
  wat: { grammar: 'wasm', label: 'WebAssembly' },
  vb: { grammar: 'vbnet', label: 'VB.NET' },
}

const fenceLanguages: Record<string, CodeFenceSyntax> = {
  ...languages,
  javascript: { grammar: 'javascript', label: 'JavaScript' },
  typescript: { grammar: 'typescript', label: 'TypeScript' },
  json5: { grammar: 'json', label: 'JSON' },
  vue: { grammar: 'xml', label: 'Vue' },
  svelte: { grammar: 'xml', label: 'Svelte' },
  xhtml: { grammar: 'xml', label: 'HTML' },
  python: { grammar: 'python', label: 'Python' },
  python3: { grammar: 'python', label: 'Python' },
  py3: { grammar: 'python', label: 'Python' },
  shell: { grammar: 'shell', label: 'Shell' },
  console: { grammar: 'shell', label: 'Shell' },
  powershell: { grammar: 'powershell', label: 'PowerShell' },
  pwsh: { grammar: 'powershell', label: 'PowerShell' },
  posh: { grammar: 'powershell', label: 'PowerShell' },
  dos: { grammar: 'dos', label: 'Batch' },
  batch: { grammar: 'dos', label: 'Batch' },
  'c++': { grammar: 'cpp', label: 'C++' },
  csharp: { grammar: 'csharp', label: 'C#' },
  'c#': { grammar: 'csharp', label: 'C#' },
  dotnet: { grammar: 'csharp', label: 'C#' },
  golang: { grammar: 'go', label: 'Go' },
  rust: { grammar: 'rust', label: 'Rust' },
  kotlin: { grammar: 'kotlin', label: 'Kotlin' },
  objc: { grammar: 'objectivec', label: 'Objective-C' },
  objectivec: { grammar: 'objectivec', label: 'Objective-C' },
  'objective-c': { grammar: 'objectivec', label: 'Objective-C' },
  ruby: { grammar: 'ruby', label: 'Ruby' },
  mysql: { grammar: 'sql', label: 'SQL' },
  postgres: { grammar: 'sql', label: 'SQL' },
  postgresql: { grammar: 'sql', label: 'SQL' },
  pgsql: { grammar: 'sql', label: 'SQL' },
  sqlite: { grammar: 'sql', label: 'SQL' },
  tsql: { grammar: 'sql', label: 'SQL' },
  plsql: { grammar: 'sql', label: 'SQL' },
  dockerfile: { grammar: 'dockerfile', label: 'Dockerfile' },
  docker: { grammar: 'dockerfile', label: 'Dockerfile' },
  cfg: { grammar: 'ini', label: 'INI' },
  conf: { grammar: 'ini', label: 'Config' },
  env: { grammar: 'ini', label: 'Env' },
  dotenv: { grammar: 'ini', label: 'Env' },
  properties: { grammar: 'ini', label: 'Properties' },
  makefile: { grammar: 'makefile', label: 'Makefile' },
  make: { grammar: 'makefile', label: 'Makefile' },
  mk: { grammar: 'makefile', label: 'Makefile' },
  http: { grammar: 'http', label: 'HTTP' },
  https: { grammar: 'http', label: 'HTTP' },
  perl: { grammar: 'perl', label: 'Perl' },
  elixir: { grammar: 'elixir', label: 'Elixir' },
  haskell: { grammar: 'haskell', label: 'Haskell' },
  nginx: { grammar: 'nginx', label: 'Nginx' },
  protobuf: { grammar: 'protobuf', label: 'Protobuf' },
  latex: { grammar: 'latex', label: 'LaTeX' },
  wasm: { grammar: 'wasm', label: 'WebAssembly' },
  vbnet: { grammar: 'vbnet', label: 'VB.NET' },
  text: { grammar: null, label: 'Plain text' },
  txt: { grammar: null, label: 'Plain text' },
  plaintext: { grammar: null, label: 'Plain text' },
  plain: { grammar: null, label: 'Plain text' },
}

export function codeFenceSyntax(language: string | undefined): CodeFenceSyntax | null {
  if (!language) return null
  const raw =
    language
      .trim()
      .replace(/^language-/i, '')
      .split(/\s+/)[0] ?? ''
  if (!raw) return null
  const key = raw.toLowerCase()
  if (Object.hasOwn(fenceLanguages, key)) return fenceLanguages[key]!
  return { grammar: null, label: raw }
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
