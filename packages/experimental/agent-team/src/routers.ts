/** Deterministic project message routing. No model call or roster mutation. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ProjectTeamPermission } from '@deepseek-ai/dsh-workspace/types'
import { TeamError } from './error.ts'
import type { TeamMemberView } from './types.ts'

import { routeTask, skills, type Skill } from '@deepseek-ai/dsh-workspace'

export { routeTask }
type Route = { member: TeamMemberView; skill: Skill | 'named'; decidedBy: 'owner' | 'rules' }

/**
 * Resolve an explicit address or a single eligible specialist in the current project.
 * @param members - Current project roster with Host turn status.
 * @param text - Validated owner message.
 * @param target - Explicit member selection, if any.
 * @param permission - Effective member permission from project state.
 * @returns A single handoff. Ambiguous matches require an owner selection.
 */
export function routeMember(members: readonly TeamMemberView[], text: string, target: SessionId | undefined,
  permission: (id: SessionId) => ProjectTeamPermission): Route {
  const active = members.filter(row => row.role === 'teammate' && (row.status === 'inactive' || row.status === 'running'))
  if (target !== undefined) {
    const member = active.find(row => row.id === target)
    if (!member) throw new TeamError('Select an active member of this project', 'TEAM_INVALID_TARGET')
    return { member, skill: 'named', decidedBy: 'owner' }
  }
  const skill = routeTask(text)
  if (skill !== undefined) {
    const available = active.filter(row => row.status === 'inactive' && permission(row.id) === 'workspace-write')
    const named = available.filter(row => row.name === skill)
    const matches = named.length ? named : available.filter(row => skills[skill].test(row.description ?? ''))
    const member = matches[0]
    if (member && matches.length === 1) return { member, skill, decidedBy: 'rules' }
  }
  throw new TeamError('Select a member or add an available specialist', 'TEAM_ROUTE_UNAVAILABLE')
}
