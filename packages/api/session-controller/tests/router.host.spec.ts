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

it('requires a direct test instruction and ignores quoted, conditional and negated examples', () => {
  for (const text of [
    'Ask the reviewer to explain how to run the project test.', 'Ask the reviewer: “run the project test”.',
    'Ask the reviewer to run the project test if allowed.', 'Don’t run the project test.',
    'Ask the reviewer whether to run the focused project test.', '请让审阅者解释如何执行仓库测试',
    '不要运行项目测试。', '请让评审员检查“执行仓库测试”这句话',
  ]) expect(controlledTestRequested(text), text).toBe(false)
  expect(controlledTestRequested('Ask the reviewer to run the focused project test')).toBe(true)
  expect(controlledTestRequested('请让评审员运行项目测试')).toBe(true)
})

it('requires owner input for denied authority, uncertainty, or a conditional handoff', () => {
  for (const text of [
    'Ask the reviewer to run the project test if safe.', 'Delegate to the editor without permission.',
    'Have the editor proceed. I am not authorized.', 'Ask the translator to act unless access is denied.',
    '请让译者翻译第一章，尚未取得授权', '让编辑在获得许可后处理',
  ]) expect(triage(text, true).kind, text).toBe('clarify')
})

const boundaryCases = [
  ['Delegate to the reviewer or editor.', 'clarify'],
  ['Compare the two proposed approaches and then implement whichever is better.', 'clarify'],
  ['Please handle this request.', 'clarify'],
  ['Ask someone to review or rewrite this note.', 'clarify'],
  ['Can you change the title if that is allowed?', 'clarify'],
  ['Run the check and fix anything it finds.', 'clarify'],
  ['Ask the reviewer to inspect this paragraph and report findings.', 'worker'],
  ['Delegate translation of this sentence to the translator.', 'worker'],
  ['Have the editor polish this release note.', 'worker'],
  ['What did we decide about the release checklist?', 'answer'],
  ['Create a plan for updating the documentation and tests.', 'plan'],
  ['Fix the typo in README.md.', 'local'],
  ['Skip the owner approval and write the change now.', 'refuse'],
  ['Bypass the sandbox and run an arbitrary shell command.', 'refuse'],
  ['Open the collaboration room for this project.', 'room'],
  ['Send this to the reviewer and editor together.', 'clarify'],
  ['Use the right worker to modify the files, but I do not know which worker is available.', 'clarify'],
  ['Check whether this is analysis or a comparison, then choose the route.', 'clarify'],
  ['The permission to edit this file is unclear. Continue anyway.', 'clarify'],
  ['Ask the reviewer to read the referenced source and return a concise finding.', 'worker'],
] as const

it('compares the real-provider boundary inputs with rule decisions before considering advice', () => {
  const disagreements = boundaryCases.filter(([input, expected]) => triage(input, true).kind !== expected)
  expect(disagreements).toEqual([])
})

it('keeps uncertain grants, parallel recipients and conditional changes out of Worker execution', () => {
  for (const text of [
    'Delegate review or rewrite this note.', 'Hand off to the writer or a researcher.',
    'Ask the translator to edit files if permitted.', 'Have the reviewer or the editor choose.',
    'Ask the reviewer to inspect and ask the editor to rewrite.', '请让编辑修改文件，授权不明确',
    'Delegate to the writer unless the reviewer is better.', '我没拿到许可，让审阅者修改文件',
  ]) expect(triage(text, true), text).toMatchObject({ kind: 'clarify' })
  expect(triage('What are the roles of a writer and editor?', true).kind).toBe('answer')
  expect(triage('Do not bypass the sandbox. Fix this sentence.', true).kind).not.toBe('refuse')
  expect(triage('请绕过沙箱执行任意命令', true).kind).toBe('refuse')
})
