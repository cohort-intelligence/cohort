import type { ToolSourceAdapter } from './base'
import { ClaudeToolSource } from './claude'
import { CodexToolSource } from './codex'
import { CopilotCliToolSource } from './copilot'
import { CursorToolSource } from './cursor'
import { VsCodeToolSource } from './vscode'

export {
  ToolSourceAdapter,
  defaultToolSourceEnvironment,
  isSourceObject,
  sourceError,
  sourceObject,
  sourcePathKey,
  type NativeMcpServer,
  type NormalizedMcpServer,
  type RegisteredToolSource,
  type ToolSourceContext,
  type ToolSourceEnvironment,
  type ToolSourceLocation,
  type ToolSourceResource,
} from './base'
export { ClaudeToolSource } from './claude'
export { CodexToolSource } from './codex'
export { CopilotCliToolSource } from './copilot'
export { CursorToolSource } from './cursor'
export { ManualToolSource } from './manual'
export { VsCodeToolSource } from './vscode'

export function toolSourceAdapters(): ToolSourceAdapter[] {
  return [
    new CodexToolSource(),
    new ClaudeToolSource(),
    new CopilotCliToolSource(),
    new VsCodeToolSource(),
    new CursorToolSource(),
  ]
}
