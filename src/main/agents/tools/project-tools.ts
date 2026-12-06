import { defineAgentTool as defineTool } from '../runtime/define-tool'
import type { HarnessTools } from '../interfaces/invocation'
import type { HostToolRun, HostToolCollaborators } from './contracts'
import type { ToolGuard } from './guard'
import { HOST_TOOL } from '../../../shared/host-tool-names'
import { diffParameters, checkParameters } from './parameters'
import { inspectProject, readProjectDiff } from '../../projects/project-files'
import { sameCodeState } from '../../../shared/code-state'

export function createProjectTools(
  run: HostToolRun,
  collaborators: HostToolCollaborators,
  guarded: ToolGuard,
): HarnessTools {
  const { operation, runId, context, signal } = run
  return [
    defineTool(HOST_TOOL.projectDiff, {
      description:
        'Read actual working-directory changes, optionally for one path. Includes existing user changes; do not claim all changes as yours.',
      parameters: diffParameters,
      handler: (args) =>
        guarded('Project diff', async () => {
          const { path } = diffParameters.parse(args)
          const before = await inspectProject(context.directory)
          const diff = path
            ? await readProjectDiff(context.directory, path, 'HEAD', before.changes)
            : (
                await Promise.all(
                  before.changes.map((change) =>
                    readProjectDiff(context.directory, change.path, 'HEAD', before.changes),
                  ),
                )
              ).join('\n')
          if (!sameCodeState(before.codeState, (await inspectProject(context.directory)).codeState))
            throw new Error('The code changed while reading project changes.')
          return { diff, codeState: before.codeState }
        }),
    }),
    defineTool(HOST_TOOL.runProjectCheck, {
      description:
        'Run an existing npm check in this working directory using configured tool permissions; retain actual output and exact Code State.',
      parameters: checkParameters,
      handler: (args) =>
        guarded('Run project check', () =>
          collaborators.runCheck(
            operation,
            runId,
            context.member,
            checkParameters.parse(args).name,
            signal,
          ),
        ),
    }),
  ]
}
