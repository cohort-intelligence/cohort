import { ChevronDown, Plus, Users } from 'lucide-react'
import { Popover } from '../components/Popover'
import { SidebarAgentTeam, type AgentTeamNavigation } from './SidebarAgentTeam'
import type { Project, Discussion } from '../../shared/contracts'
import { TEAM_LIMITS } from '../../shared/team-values'
import './project-team.css'

export function ProjectTeam(
  props: AgentTeamNavigation & {
    project: Project
    discussion: Discussion | undefined
    blocked: boolean
    disabled: boolean
  },
) {
  const { project, runs, approvals, createBlocked, createAgent } = props
  const members = project.team.members
  return (
    <>
      <Popover
        label="Project Team"
        className="project-roster"
        triggerProps={{
          className: 'project-team-trigger',
          'aria-label': `Project Team (${members.length})`,
          title: 'Project Team',
          disabled: props.disabled,
        }}
        trigger={
          <>
            <Users size={16} />
            {members.slice(0, 3).map((member) => (
              <span
                key={member.id}
                title={member.name}
                className="team-face"
                data-state={
                  approvals.some((a) => a.projectId === project.id && a.memberId === member.id)
                    ? 'waiting'
                    : runs?.some((r) => r.projectId === project.id && r.memberId === member.id)
                      ? 'running'
                      : undefined
                }
              >
                {member.name.slice(0, 1).toUpperCase()}
              </span>
            ))}
            {members.length > 3 && <span>+{members.length - 3}</span>}
            <ChevronDown size={12} />
          </>
        }
      >
        {({ close }) => (
          <SidebarAgentTeam
            {...props}
            hidden={false}
            showHistory={(id) => {
              close()
              props.showHistory(id)
            }}
            selectAgent={(id) => {
              close()
              props.selectAgent(id)
            }}
            configureAgent={(id) => {
              close()
              props.configureAgent(id)
            }}
            manageTeam={() => {
              close()
              props.manageTeam()
            }}
            createAgent={() => {
              close()
              createAgent()
            }}
            duplicateAgent={(m) => {
              close()
              props.duplicateAgent(m)
            }}
            removeAgent={(m) => {
              close()
              props.removeAgent(m)
            }}
            saveTemplate={(m) => {
              close()
              props.saveTemplate(m)
            }}
          />
        )}
      </Popover>
      <button
        className="icon-button team-add"
        aria-label="New Agent"
        title="New Agent from library or blank"
        disabled={
          createBlocked || members.length >= TEAM_LIMITS.members || Boolean(project.settingsError)
        }
        onClick={createAgent}
      >
        <Plus size={15} />
      </button>
    </>
  )
}
