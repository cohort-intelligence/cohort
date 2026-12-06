import { useLayoutEffect, useRef, useState } from 'react'
import type { Plugin, TeamDefinition, TeamMember } from '../../shared/contracts'
import { usePluginLibrary } from '../plugins/PluginLibraryContext'
import {
  selectImportedPlugins,
  type CapabilityDraftSave,
  type PluginImportTarget,
} from '../plugins/plugin-import-target'

interface Props {
  projectId: string
  team: TeamDefinition
  member: TeamMember
  saveLabel: CapabilityDraftSave
  change(team: TeamDefinition, member: TeamMember): void
  blocked?: boolean
  showLibraryLink?: boolean
}

export function AgentCapabilityImportActions(props: Props) {
  const library = usePluginLibrary()
  const [notice, setNotice] = useState<string | null>(null)
  const current = useRef(props)
  current.current = props
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const { projectId, member, blocked, saveLabel } = props
  const read = () => {
    const latest = current.current
    if (
      !mounted.current ||
      latest.blocked ||
      latest.projectId !== projectId ||
      latest.member.id !== member.id
    )
      return
    return { team: latest.team, member: latest.member }
  }
  const target: PluginImportTarget = {
    projectId,
    memberId: member.id,
    draft: {
      saveLabel,
      read,
      apply: (plugins: Plugin[]) => {
        const latest = read()
        if (!latest) throw new Error('The original Agent draft is no longer available.')
        const next = selectImportedPlugins(latest.team, latest.member, plugins)
        current.current.change(next.team, next.member)
        setNotice(
          `${plugins.length} ${plugins.length === 1 ? 'capability selected' : 'capabilities selected'} in this draft. Choose ${saveLabel} to apply. Imported resources stay in the global library.`,
        )
      },
    },
  }
  return (
    <>
      <div className="agent-options-actions">
        <button
          type="button"
          className="text-link"
          disabled={blocked}
          onClick={() => library.add('skill', target)}
        >
          Add Skill
        </button>
        <button
          type="button"
          className="text-link"
          disabled={blocked}
          onClick={() => library.add('mcp', target)}
        >
          Connect tools
        </button>
        <button
          type="button"
          className="text-link"
          disabled={blocked}
          onClick={() => library.importFromTools(target)}
        >
          Import from tools
        </button>
        {props.showLibraryLink && (
          <button
            type="button"
            className="text-link agent-options-library-link"
            onClick={(event) => library.manage(event.currentTarget)}
          >
            Manage library
          </button>
        )}
      </div>
      {notice && (
        <p className="muted" role="status">
          {notice}
        </p>
      )}
    </>
  )
}
