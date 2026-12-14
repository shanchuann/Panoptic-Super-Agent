import { describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { routeMember, routeTask } from '../src/routers.ts'
import type { TeamMemberView } from '../src/types.ts'

const writer: TeamMemberView = {
  id: 'author-1' as SessionId, name: 'writer', role: 'teammate', status: 'inactive', diagnostics: [],
}
const standard = () => 'workspace-write' as const

describe('project routers', () => {
  it.each([
    ['起草一份项目简报', 'writer'], ['写一篇产品介绍', 'writer'], ['Draft a proposal', 'writer'],
    ['Compose a memo', 'writer'], ['改写开头', 'editor'], ['Polish this draft', 'editor'],
    ['润色一下这段话', 'editor'], ['Translate the draft', 'translator'], ['翻译为英文', 'translator'],
    ['审阅我的提案', 'reviewer'], ['Review this code', 'reviewer'], ['研究行业趋势', 'researcher'],
    ['Find sources for a report', 'researcher'], ['调研用户需求', 'researcher'], ['修复导出故障', 'developer'],
    ['写代码实现排序', 'developer'], ['Implement sorting', 'developer'], ['分析数据', 'analyst'],
    ['For the draft below, translate it into Spanish', 'translator'], ['把这份文案翻译成英文', 'translator'],
    ['For this code, write a summary', 'writer'], ['Write code for sorting', 'developer'], ['the draft', undefined],
    ['请审阅文案', 'reviewer'], ['Please draft a memo', 'writer'], ['翻译这份草稿', 'translator'],
    ['Could you draft a welcome note?', 'writer'], ['Please code a sorting function.', 'developer'],
    ['Can you please draft a report?', 'writer'], ['Would you review this code?', 'reviewer'],
    ['Please translate the draft', 'translator'], ['Please polish the code sample', 'editor'],
    ['Analyze data', 'analyst'], ['谢谢', undefined], ['Hello', undefined],
  ])('classifies %s', (text, skill) => { expect(routeTask(text)).toBe(skill) })

  it('prefers an exact specialist, then a unique role description', () => {
    const other = { ...writer, id: 'a2' as SessionId, name: 'a2', description: 'technical writer' }
    expect(routeMember([other, writer], 'Draft a memo', undefined, standard).member).toBe(writer)
    expect(routeMember([other], 'Draft a memo', undefined, standard).member).toBe(other)
    expect(() => routeMember([other, { ...writer, name: 'a1', description: '写作' }], '写一份报告', undefined, standard)).toThrow()
  })

  it('never guesses a target or silently upgrades permissions', () => {
    const busy = { ...writer, status: 'running' as const }
    const lead = { ...writer, role: 'lead' as const }
    expect(() => routeMember([lead, busy], 'Draft a memo', undefined, standard)).toThrow()
    expect(() => routeMember([writer], 'Draft a memo', undefined, () => 'danger-full-access')).toThrow()
    expect(() => routeMember([writer], 'Hello', undefined, standard)).toThrow()
    expect(() => routeMember([lead], 'Hello', lead.id, standard)).toThrow()
    expect(routeMember([busy], 'Hello', writer.id, standard)).toMatchObject({ member: busy, decidedBy: 'owner' })
  })
})
