import { z } from 'zod'
import { fileViewSchema } from './contracts/project'
import { GIT_DIFF_LIMITS, gitChangeGroupSchema } from './git-status'

export const WORKBENCH_LIMITS = {
  minimum: 360,
  initial: 460,
  conversation: 350,
  split: 711,
  filesSplit: 420,
  highlightBytes: 256 * 1024,
  highlightLines: 5_000,
  savedDirectories: 32,
  savedTabs: 32,
  savedFolders: 2_000,
} as const

const identifier = z.string().min(1).max(160)
export const workbenchScopeSchema = z
  .object({ projectId: identifier, directoryKey: identifier, sourceId: identifier })
  .strict()
export type WorkbenchScope = z.infer<typeof workbenchScopeSchema>

export const workbenchContextSchema = z
  .object({ scope: workbenchScopeSchema, directory: z.string().min(1).max(4096) })
  .strict()
export type WorkbenchContext = z.infer<typeof workbenchContextSchema>

export const workbenchFileSchema = z
  .object({ scope: workbenchScopeSchema, file: fileViewSchema })
  .strict()
export type WorkbenchFile = z.infer<typeof workbenchFileSchema>

export const WORKBENCH_TOOLS = ['files', 'terminal', 'git-diffs'] as const
export const workbenchToolSchema = z.enum(WORKBENCH_TOOLS)
export type WorkbenchTool = z.infer<typeof workbenchToolSchema>
export type WorkbenchMode = 'split' | 'compact' | 'expanded'
export const workbenchTabIdSchema = identifier
const relativePath = z.string().max(4096)
const tabShape = { id: workbenchTabIdSchema, ordinal: z.number().int().positive() }
const filesTabSchema = z
  .object({
    ...tabShape,
    kind: z.literal('files'),
    path: relativePath.nullable(),
    folders: z.array(relativePath).max(WORKBENCH_LIMITS.savedFolders),
    query: z.string().max(200),
    scroll: z.number().finite().nonnegative(),
  })
  .strict()
export type WorkbenchFilesTab = z.infer<typeof filesTabSchema>
const gitTabSchema = z
  .object({
    ...tabShape,
    kind: z.literal('git-diffs'),
    path: relativePath.nullable(),
    group: gitChangeGroupSchema,
    message: z.string().max(GIT_DIFF_LIMITS.message),
  })
  .strict()
export type WorkbenchGitTab = z.infer<typeof gitTabSchema>
export const workbenchTabSchema = z.discriminatedUnion('kind', [
  filesTabSchema,
  z.object({ ...tabShape, kind: z.literal('terminal') }).strict(),
  gitTabSchema,
])
export type WorkbenchTab = z.infer<typeof workbenchTabSchema>
export const workbenchViewSchema = z
  .object({
    tabs: z
      .array(workbenchTabSchema)
      .max(WORKBENCH_LIMITS.savedTabs)
      .refine((tabs) => new Set(tabs.map((tab) => tab.id)).size === tabs.length),
    active: workbenchTabIdSchema.nullable(),
    open: z.boolean(),
    expanded: z.boolean(),
    width: z.number().finite().min(WORKBENCH_LIMITS.minimum),
    touched: z.number().finite().nonnegative(),
  })
  .strict()
  .refine((view) =>
    view.tabs.length
      ? view.tabs.some((tab) => tab.id === view.active)
      : view.active === null && !view.open,
  )
  .transform((view) => {
    const singletons = new Map<WorkbenchTool, string>()
    for (const tab of view.tabs) {
      if (tab.kind !== 'terminal' && (!singletons.has(tab.kind) || tab.id === view.active))
        singletons.set(tab.kind, tab.id)
    }
    return {
      ...view,
      tabs: view.tabs.filter(
        (tab) => tab.kind === 'terminal' || singletons.get(tab.kind) === tab.id,
      ),
    }
  })
export type WorkbenchView = z.infer<typeof workbenchViewSchema>

export const workbenchPreferencesSchema = z
  .object({
    version: z.literal(2),
    directories: z
      .record(identifier, workbenchViewSchema)
      .refine((entries) => Object.keys(entries).length <= WORKBENCH_LIMITS.savedDirectories),
  })
  .strict()
export type WorkbenchPreferences = z.infer<typeof workbenchPreferencesSchema>

export function emptyWorkbenchView(): WorkbenchView {
  return {
    tabs: [],
    active: null,
    open: false,
    expanded: false,
    width: WORKBENCH_LIMITS.initial,
    touched: 0,
  }
}

export function workbenchToolLabel(kind: WorkbenchTool): string {
  return { files: 'Files', terminal: 'Terminal', 'git-diffs': 'Git Diffs' }[kind]
}

export function workbenchTabLabel(tab: WorkbenchTab, tabs: readonly WorkbenchTab[]): string {
  const kind = workbenchToolLabel(tab.kind)
  return tabs.some((other) => other.kind === tab.kind && other.id !== tab.id)
    ? `${kind} ${tab.ordinal}`
    : kind
}

export function addWorkbenchTab(
  view: WorkbenchView,
  kind: WorkbenchTool,
  id: string,
): WorkbenchView & { active: string } {
  const existing =
    view.tabs.find((tab) => tab.id === id) ??
    (kind !== 'terminal' ? view.tabs.find((tab) => tab.kind === kind) : undefined)
  if (existing) return { ...view, active: existing.id, open: true }
  if (view.tabs.length >= WORKBENCH_LIMITS.savedTabs)
    throw new Error('Close an unused workspace tool tab before opening another (32 tabs maximum).')
  const ordinal =
    Math.max(0, ...view.tabs.filter((tab) => tab.kind === kind).map((tab) => tab.ordinal)) + 1
  const tab: WorkbenchTab =
    kind === 'files'
      ? { id, kind, ordinal, path: null, folders: [], query: '', scroll: 0 }
      : kind === 'git-diffs'
        ? { id, kind, ordinal, path: null, group: 'changes', message: '' }
        : { id, kind, ordinal }
  const tabs = [...view.tabs, tab]
  return {
    ...view,
    tabs: WORKBENCH_TOOLS.flatMap((tool) => tabs.filter((item) => item.kind === tool)),
    active: id,
    open: true,
  }
}

export function removeWorkbenchTab(view: WorkbenchView, id: string): WorkbenchView {
  const index = view.tabs.findIndex((tab) => tab.id === id)
  if (index < 0) return view
  const tabs = view.tabs.filter((tab) => tab.id !== id)
  return {
    ...view,
    tabs,
    active: view.active === id ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : view.active,
    open: view.open && tabs.length > 0,
  }
}

export function sameWorkbenchScope(left: WorkbenchScope, right: WorkbenchScope): boolean {
  return (
    left.projectId === right.projectId &&
    left.directoryKey === right.directoryKey &&
    left.sourceId === right.sourceId
  )
}
