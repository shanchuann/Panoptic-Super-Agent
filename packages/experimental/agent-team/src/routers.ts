/** Deterministic project message routing. No model call or roster mutation. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ProjectTeamPermission } from '@deepseek-ai/dsh-workspace/types'
import { TeamError } from './error.ts'
import type { TeamMemberView } from './types.ts'

const skills = {
  translator: /翻译|译成|译为|译者|英译|中译|\btranslat(?:e|ion|or)\b/iu,
  editor: /编辑|改写|润色|校对|精简|修订|\b(?:edit(?:or)?|revise|rewrite|proofread|polish)\b/iu,
  reviewer: /评审|审查|审阅|审稿|核查|\b(?:review(?:er)?|critique|audit)\b/iu,
  researcher: /调研|研究|检索|查找|搜集|收集资料|\b(?:research(?:er)?|investigate|find sources)\b/iu,
  developer: /编程|开发|实现|修复|写代码|写测试|\b(?:develop(?:er)?|programmer|code|implement|debug|fix)\b/iu,
  analyst: /数据分析|分析数据|统计|\b(?:analyst|analy[sz]e data|statistics)\b/iu,
  writer: /写作|写手|撰写|起草|创作|文案|写一|写份|写篇|\b(?:writ(?:e|er|ing)|draft|compose|author|copywriter)\b/iu,
}

type Skill = keyof typeof skills
// Only verbs select an operation. Role names and subjects such as "code" can describe a member.
const actions: Record<Skill, RegExp> = {
  translator: /翻译|译成|译为|英译|中译|\btranslate\b/iu,
  editor: /编辑|改写|润色|校对|精简|修订|\b(?:edit|revise|rewrite|proofread|polish)\b/iu,
  reviewer: /评审|审查|审阅|审稿|核查|\b(?:review|critique|audit)\b/iu,
  researcher: /调研|研究|检索|查找|搜集|收集资料|\b(?:research|investigate|find sources)\b/iu,
  developer: /编程|开发|实现|修复|写代码|写测试|^code\b|\b(?:develop|implement|debug|fix|write (?:code|tests?))\b/iu,
  analyst: /数据分析|分析数据|统计|\banaly[sz]e data\b/iu,
  writer: /写作|撰写|起草|创作|写一|写份|写篇|\b(?:write|compose)\b|^draft\b/iu,
}
type Route = { member: TeamMemberView; skill: Skill | 'named'; decidedBy: 'owner' | 'rules' }

/**
 * Classify the first requested operation. Prefer a specialized verb over generic writing.
 * @param text - Owner's original message.
 * @returns A supported work type or no match.
 */
export function routeTask(text: string): Skill | undefined {
  const request = text.trimStart().replace(/^(?:please\s+)?(?:(?:could|can|would|will)\s+you\s+)?(?:please\s+)?/iu, '')
  let first: Skill | undefined
  let offset = Infinity
  for (const skill of Object.keys(actions) as Skill[]) {
    const at = request.search(actions[skill])
    if (at >= 0 && at < offset) {
      first = skill
      offset = at
    }
  }
  return first
}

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
