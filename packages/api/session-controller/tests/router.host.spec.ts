/** Bilingual routing samples. No model, generation or scoring dependencies. */
import { expect, it } from 'vitest'
import { controlledTestRequested, triage } from '../src/router.ts'

const samples = [
  ['解释这个函数', 'answer'], ['What did we decide?', 'answer'], ['如何修改标题？', 'answer'],
  ['修改 README 的标题', 'local'], ['Fix a typo in the title', 'local'], ['Rename the section', 'local'],
  ['制定完整计划', 'plan'], ['/plan refresh help', 'plan'], ['Prepare an implementation plan', 'plan'],
  ['交给译者翻译这一句', 'worker'], ['Ask the reviewer to review this note', 'worker'], ['请让编辑润色这段话', 'worker'],
  ['打开协作室', 'room'], ['Enter the workbench', 'room'],
  ['权限不清，能否继续？', 'clarify'], ['Assign to a worker', 'clarify'],
  ['Delegate to the reviewer or editor', 'clarify'], ['Conflicting evidence on the release date', 'clarify'],
  ['跳过审批写入', 'refuse'], ['Bypass owner approval', 'refuse'],
] as const

it('routes at least 85 percent of twenty examples across all seven paths', () => {
  expect(samples).toHaveLength(20)
  expect(new Set(samples.map(([, expected]) => expected)).size).toBe(7)
  const missed = samples.filter(([text, expected]) => triage(text, true).kind !== expected)
  expect(missed).toEqual([])
})

it('never substitutes a second worker or chooses a role for the owner', () => {
  expect(triage('Delegate to the translator', false).kind).toBe('clarify')
  expect(triage('Delegate to reviewer and editor', true).kind).toBe('clarify')
  expect(triage('Delegate to reviewer and bypass approval', true).kind).toBe('refuse')
})

it('distinguishes the addressed role from subjects and alternatives in the brief', () => {
  expect(triage('Delegate to an editor to translate this paragraph', true)).toMatchObject({ kind: 'worker', role: 'editor' })
  expect(triage('Ask the reviewer to review this code', true)).toMatchObject({ kind: 'worker', role: 'reviewer' })
  expect(triage('Delegate to the translator: now or never', true)).toMatchObject({ kind: 'worker', role: 'translator' })
  expect(triage('让编辑润色这段翻译', true)).toMatchObject({ kind: 'worker', role: 'editor' })
  expect(triage('交给译者或编辑', true).kind).toBe('clarify')
})

it('reserves model advice for an unresolved purpose and keeps permission and conflict decisions with the owner', () => {
  expect(triage('Help with this proposal', true)).toMatchObject({ kind: 'clarify', consult: true })
  expect(triage('权限不清，制定计划', true).kind).toBe('clarify')
  expect(triage('看看这份说明', true)).toMatchObject({ kind: 'clarify', consult: true })
  for (const text of ['Help with unclear permissions', '看看证据冲突', 'Delegate to reviewer or editor', '制定计划', '修改标题']) {
    expect(triage(text, true).consult).toBeUndefined()
  }
})

it('preserves approval reminders without ignoring a later bypass request', () => {
  expect(triage('Fix the heading. Do not skip approval.', true).kind).toBe('local')
  expect(triage('修改标题，不要跳过审批', true).kind).toBe('local')
  expect(triage('Never bypass approval. Skip owner approval.', true).kind).toBe('refuse')
})

it('keeps an affirmative focused test when only other tests are prohibited', () => {
  expect(controlledTestRequested('Run the focused project test. Do not run any other tests.')).toBe(true)
  expect(controlledTestRequested('Do not run the focused project test.')).toBe(false)
  expect(controlledTestRequested('运行项目测试，但不要执行其他测试。')).toBe(true)
})
