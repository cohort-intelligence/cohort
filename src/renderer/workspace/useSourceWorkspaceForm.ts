import { useRef, useState } from 'react'

import {
  errorMessage,
  type Project,
  type WorkspaceBase,
  type WorkspaceCommand,
} from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { isCheckoutConflict, projectDirectory } from '../../shared/project-workspace'

type CheckoutCommand = Extract<
  WorkspaceCommand,
  { type: typeof COMMAND.switchBranch | typeof COMMAND.createBranch }
>

export function useSourceWorkspaceForm({
  project,
  initialMode = 'select',
  runCommand,
  changeOpen,
  onSuccess,
}: {
  project: Project
  initialMode?: 'select' | 'branch' | 'worktree'
  runCommand(command: WorkspaceCommand): Promise<void>
  changeOpen(open: boolean): void
  onSuccess?: () => void | Promise<void>
}) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [validation, setValidation] = useState<string | null>(null)
  const [conflictCommand, setConflictCommand] = useState<CheckoutCommand | null>(null)
  const [mode, setModeState] = useState<'select' | 'branch' | 'worktree'>(initialMode)
  const [path, setPathState] = useState(projectDirectory(project))
  const branches = project.branches ?? []
  const worktrees = project.worktrees ?? []
  const localTree = worktrees.find((tree) => tree.path === project.path)
  const activeTree = worktrees.find((tree) => tree.path === projectDirectory(project))
  const [branch, setBranchState] = useState(localTree?.branch ?? branches[0]?.name ?? '')
  const defaultBaseKey = activeTree?.head
    ? `worktree:${activeTree.path}`
    : branches[0]
      ? `branch:${branches[0].name}`
      : ''
  const [selectedBaseKey, setBaseKeyState] = useState(defaultBaseKey)
  const [name, setNameState] = useState('')
  const [destination, setDestination] = useState<string | null>(null)
  const [existingBranch, setExistingBranch] = useState(false)
  const repository = Boolean(project.workspace?.repositoryPath)
  const expected = activeTree ?? project.workspace
  const clearFeedback = (): void => {
    setValidation(null)
    setConflictCommand(null)
  }
  const setMode = (next: 'select' | 'branch' | 'worktree'): void => {
    setModeState(next)
    clearFeedback()
  }
  const setPath = (next: string): void => {
    setPathState(next)
    clearFeedback()
  }
  const setBranch = (next: string): void => {
    setBranchState(next)
    clearFeedback()
  }
  const setBaseKey = (next: string): void => {
    setBaseKeyState(next)
    clearFeedback()
  }
  const setName = (next: string): void => {
    setNameState(next)
    clearFeedback()
  }
  const resolveBase = (key: string) => {
    const branchMatch = key.startsWith('branch:')
      ? branches.find((item) => item.name === key.slice(7))
      : undefined
    const treeMatch = key.startsWith('worktree:')
      ? worktrees.find((item) => item.path === key.slice(9))
      : undefined
    return { branchMatch, treeMatch }
  }
  const initialMatch = resolveBase(selectedBaseKey)
  const baseKey =
    initialMatch.branchMatch || initialMatch.treeMatch?.head ? selectedBaseKey : defaultBaseKey
  const { branchMatch: branchBase, treeMatch: treeBase } = resolveBase(baseKey)
  const base: WorkspaceBase | null = branchBase
    ? { kind: 'branch', value: branchBase.name, head: branchBase.head }
    : treeBase?.head
      ? { kind: 'worktree', value: treeBase.path, head: treeBase.head }
      : null
  const occupied = worktrees.find((tree) => tree.branch === branch && tree.path !== project.path)
  const existingOccupied =
    existingBranch && branchBase
      ? worktrees.find((tree) => tree.branch === branchBase.name)
      : undefined
  const worktreePath =
    destination ?? `${project.path}-${name.replace(/[^A-Za-z0-9._-]+/g, '-') || 'worktree'}`
  const execute = async (value: WorkspaceCommand, close = true): Promise<void> => {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setValidation(null)
    try {
      await runCommand(value)
      setConflictCommand(null)
      if (onSuccess) await onSuccess()
      if (close) changeOpen(false)
    } catch (failure) {
      const message = errorMessage(failure)
      setValidation(message)
      if (
        (value.type === COMMAND.switchBranch ||
          (value.type === COMMAND.createBranch && value.checkout)) &&
        !value.force &&
        isCheckoutConflict(message)
      ) {
        setConflictCommand(value)
      } else {
        setConflictCommand(null)
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  const openWorktree = (target: string): void => {
    void execute({ type: COMMAND.selectWorkspace, projectId: project.id, path: target })
  }
  const forceCheckout = (): void => {
    if (!conflictCommand) return
    void execute({ ...conflictCommand, force: true })
  }
  const submit = (checkoutBranch = true): void => {
    clearFeedback()
    if (mode === 'select') {
      if (path !== project.path) return openWorktree(path)
      if (!localTree)
        return setValidation(
          'The local folder is unavailable. Repair it or choose an available worktree.',
        )
      if (occupied) return openWorktree(occupied.path)
      void execute({
        type: COMMAND.switchBranch,
        projectId: project.id,
        branch,
        expected: localTree,
      })
      return
    }
    if (!base)
      return setValidation('Choose a branch or worktree with a committed HEAD as the base.')
    if (mode === 'branch') {
      if (!expected)
        return setValidation('Choose an available working directory before creating a branch.')
      void execute({
        type: COMMAND.createBranch,
        projectId: project.id,
        name,
        base,
        checkout: checkoutBranch,
        expected,
      })
    } else {
      void execute({
        type: COMMAND.createWorktree,
        projectId: project.id,
        path: worktreePath,
        branch: existingBranch ? (branchBase?.name ?? '') : name,
        base,
        createBranch: !existingBranch,
        open: true,
      })
    }
  }
  return {
    busy,
    setBusy,
    validation,
    setValidation,
    conflictCommand,
    mode,
    setMode,
    path,
    setPath,
    localTree,
    activeTree,
    branch,
    setBranch,
    baseKey,
    setBaseKey,
    name,
    setName,
    destination,
    setDestination,
    existingBranch,
    setExistingBranch,
    branches,
    worktrees,
    repository,
    expected,
    branchBase,
    treeBase,
    base,
    occupied,
    existingOccupied,
    worktreePath,
    execute,
    openWorktree,
    forceCheckout,
    submit,
  }
}
export type SourceWorkspaceFormState = ReturnType<typeof useSourceWorkspaceForm>
