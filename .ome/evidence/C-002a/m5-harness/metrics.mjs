/** Blind grading and paired aggregation with no dropped incidents or estimated usage. */
import assert from 'node:assert/strict'
import { decisions, deliverables, rubric, score } from './assessment.mjs'
import { safeText } from './records.mjs'

const requiredChecks = { T1: 1, T2: 1, T3: 4 }
export function emptySheet(task) {
  return {
    task, required: deliverables[task], ...Object.fromEntries([...Object.keys(rubric), ...decisions].map(key => [key, null])),
    commandEvidence: Array.from({ length: requiredChecks[task] }, () => ({ file: '', exit: null })), rationale: '',
  }
}

export function lockSheet(task, sheet, files) {
  const keys = value => Object.keys(value).sort()
  assert.deepEqual(keys(sheet), keys(emptySheet(task)))
  assert.deepEqual(sheet.required, deliverables[task])
  assert.equal(sheet.commandEvidence.length, requiredChecks[task])
  assert.ok(sheet.rationale.trim() && safeText(sheet.rationale) === sheet.rationale)
  if (sheet.complete) assert.ok(deliverables[task].every(name => files.includes(name)), 'Required artifact missing')
  for (const item of sheet.commandEvidence) {
    assert.deepEqual(keys(item), ['exit', 'file'])
    assert.ok(typeof item.file === 'string' && (!item.file || files.includes(item.file)))
    assert.ok(item.exit === null || Number.isSafeInteger(item.exit))
    if (sheet.commandsPassed) assert.ok(item.exit === 0 && item.file, 'Supply evidence for every passing command')
  }
  return score(task, sheet)
}

function median(rows) {
  const values = rows.map(row => row.wallMs)
  if (!values.length || values.some(value => !Number.isFinite(value) || value < 0)) return null
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

function total(rows, metric) {
  const values = rows.map(metric)
  if (values.some(value => !Number.isSafeInteger(value) || value < 0)) return null
  const sum = values.reduce((a, b) => a + b, 0)
  return Number.isSafeInteger(sum) ? sum : null
}

function summarize(rows) {
  const tokens = ['totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
  return {
    runs: rows.length, passed: rows.filter(row => row.passed).length, medianMs: median(rows),
    wallMs: total(rows, row => row.wallMs), interventions: total(rows, row => row.interventions),
    approvals: total(rows, row => row.approvals), rejections: total(rows, row => row.rejections),
    tokenTotals: Object.fromEntries(tokens.map(key => [key, total(rows, row => row.tokenTotals?.[key])])),
  }
}

export function compareArms(rows) {
  assert.equal(rows.length, 18)
  assert.equal(new Set(rows.map(row => row.id)).size, 18)
  const tasks = [...new Set(rows.map(row => row.task))]
  assert.equal(tasks.length, 3)
  const [solo, team] = ['A', 'B'].map(arm => {
    const trials = rows.filter(row => row.arm === arm)
    const byTask = tasks.map(task => {
      const runs = trials.filter(row => row.task === task)
      assert.equal(runs.length, 3)
      assert.equal(new Set(runs.map(row => row.repetition)).size, 3)
      assert.ok(runs.every(row => Number.isInteger(row.repetition) && row.repetition >= 1 && row.repetition <= 3
        && typeof row.passed === 'boolean'))
      return { task, ...summarize(runs), pass3: Number(runs.every(row => row.passed)) }
    })
    return { arm, ...summarize(trials), byTask, meanPass3: byTask.reduce((n, row) => n + row.pass3, 0) / byTask.length }
  })
  const gainPp = (team.meanPass3 - solo.meanPass3) * 100
  const timed = solo.medianMs > 0 && team.medianMs > 0
  const speedup = timed ? solo.medianMs / team.medianMs : null
  const timeSavings = timed ? 1 - team.medianMs / solo.medianMs : null
  const reliabilityGate = gainPp >= 10
  const timeGate = timed && team.medianMs * 10 <= solo.medianMs * 7
    && team.interventions !== null && solo.interventions !== null && team.interventions <= solo.interventions
  return { solo, team, gainPp, speedup, timeSavings, reliabilityGate, timeGate,
    recommended: reliabilityGate || timeGate, rows }
}
