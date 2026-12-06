import type { TeamDefinition, TeamMember, WorkspaceSnapshot } from '../../shared/contracts'
import { TEAM_LIMITS } from '../../shared/team-values'
import { MemberRuntimeFields } from './MemberRuntimeFields'
export { effortError } from './MemberRuntimeFields'

interface Props {
  team: TeamDefinition
  member: TeamMember
  connection: WorkspaceSnapshot['connection']
  change(member: TeamMember): void
  card?: boolean
}

export function MemberFields({ team, member, connection, change, card }: Props) {
  return (
    <>
      <MemberName member={member} change={change} />
      <MemberRuntimeFields team={team} member={member} connection={connection} change={change} />
      <MemberInstructions member={member} change={change} card={card} />
    </>
  )
}

type FieldProps = Pick<Props, 'member' | 'change'>

export function MemberName({ member, change }: FieldProps) {
  return (
    <label className="field">
      Name
      <input
        maxLength={TEAM_LIMITS.memberName}
        value={member.name}
        onChange={(event) => change({ ...member, name: event.target.value })}
      />
    </label>
  )
}

export function MemberInstructions({ member, change, card }: FieldProps & Pick<Props, 'card'>) {
  return (
    <label className="field">
      {card ? 'Initial prompt' : 'Instructions'}
      <textarea
        rows={card ? 6 : 4}
        value={member.prompt}
        onChange={(event) => change({ ...member, prompt: event.target.value })}
      />
    </label>
  )
}
