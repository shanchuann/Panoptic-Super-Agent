/** The preregistered scope, provider metrics and blind rubric are evaluated independently. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { workspaceOnly } from './observations.mjs'
import { baseline, route } from './protocol.mjs'
import { git } from './runtime.mjs'
import { hash, regular, safeText } from './records.mjs'

const require = createRequire(import.meta.url)
const team = 'packages/experimental/client-ui-agent-team/'
const inbox = 'packages/client/ui-workspace/tests/project-inbox.client.spec.tsx'
const fields = ['totalTokens', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']

export const deliverables = {
  T1: ['review.md', 'recommendations.md', 'test-plan.md', 'workspace-test.txt'],
  T2: ['review.md', 'project-inbox-tests.txt'],
  T3: ['review.md'],
}

function sum(values) {
  const result = values.reduce((total, value) => total + value, 0)
  return values.length && values.every(v => Number.isSafeInteger(v) && v >= 0) && Number.isSafeInteger(result) ? result : null
}

export function assessSessions(sessions, arm) {
  const problems = []
  const complete = sessions.length === (arm === 'B' ? 3 : 1)
    && sessions.filter(row => row.depth === 0).length === 1
    && sessions.every(row => row.depth === 0 || row.depth === 1)
    && new Set(sessions.map(row => row.id)).size === sessions.length
  if (!complete) problems.push('session-count')
  if (sessions.some(row => row.torn || !row.turnsStarted || row.turnsStarted !== row.turnsEnded.length
    || row.turnsEnded.some(reason => reason !== 'completed'))) problems.push('incomplete-turn')
  if (sessions.some(row => !row.titleUsageAvailable)) problems.push('title-usage')
  const mismatch = sessions.some(row => row.requests.some(request => Object.keys(route).some(key => request[key] !== route[key])))
  if (mismatch) problems.push('route')
  if (sessions.some(row => !workspaceOnly(row))) problems.push('permission')
  if (sessions.some(row => !row.approvalsPaired)) problems.push('approval-pairs')
  if (sessions.some(row => !row.requests.length)) problems.push('missing-header')
  const usageComplete = complete && sessions.every(row => row.usageComplete && row.titleUsageAvailable && !row.torn
    && row.usage.length > 0 && row.usage.every(item => Number.isSafeInteger(item.totalTokens) && item.totalTokens >= 0))
  const tokenTotals = Object.fromEntries(fields.map(key => [
    key, usageComplete ? sum(sessions.flatMap(row => row.usage.map(usage => usage[key]))) : null,
  ]))
  if (tokenTotals.totalTokens === null) problems.push('missing-usage')
  return { tokenTotals, problems, mismatch: mismatch || problems.includes('permission'),
    approvals: sum(sessions.map(row => row.approved)), rejections: sum(sessions.map(row => row.rejected)),
    approvalsAsked: sum(sessions.map(row => row.approvalsAsked)),
    approvalsDecided: sum(sessions.map(row => row.approvalsDecided)) }
}

// Preserve all runtime spelling, line breaks outside JSDoc, directives and other comments.
// Removing only TypeScript-recognized documentation prevents strings that resemble comments from matching.
function withoutDocumentation(filename, text) {
  const ts = require('typescript')
  const file = ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true)
  assert.equal(file.parseDiagnostics.length, 0)
  const ranges = new Map()
  function visit(node) {
    for (const comment of node.jsDoc ?? []) {
      const start = comment.getStart(file)
      const line = text.lastIndexOf('\n', start - 1) + 1
      const end = text.indexOf('\n', comment.end)
      const standalone = !text.slice(line, start).trim() && !text.slice(comment.end, end < 0 ? text.length : end).trim()
      ranges.set(standalone ? line : start, standalone ? (end < 0 ? text.length : end + 1) : comment.end)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  for (const [start, end] of [...ranges.entries()].sort(([a], [b]) => b - a)) text = text.slice(0, start) + text.slice(end)
  return text
}

export function permitted(task, path, before, after) {
  if (task === 'T2') return path === inbox && !!after?.trim()
  if (task !== 'T3' || !path.startsWith(team) || !after?.trim()) return false
  const name = path.slice(team.length)
  if (['README.md', 'README.zh.md', 'README.i18n.yaml'].includes(name)) return true
  if (!/^src\/(?:[\w.-]+\/)*[\w.-]+\.tsx?$/.test(name) || name.split('/').includes('..') || before === undefined) return false
  return withoutDocumentation(name, before) === withoutDocumentation(name, after)
}

export async function auditPatch(repo, task) {
  const list = output => output.split('\0').filter(Boolean)
  const modified = list(git(repo, 'diff', '--name-only', '--no-renames', '-z', baseline, '--'))
  const added = list(git(repo, 'ls-files', '--others', '--exclude-standard', '-z'))
  const files = [...new Set([...modified, ...added])]
  const changes = []
  const rejected = []
  let patch = ''
  for (const file of files) {
    if (!(file === inbox || file.startsWith(team)) || file.split('/').some(part => !part || part === '.' || part === '..')) {
      rejected.push(hash(file))
      continue
    }
    try {
      const bytes = await regular(join(repo, file))
      const after = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      const before = added.includes(file) || !git(repo, 'ls-tree', '--name-only', baseline, '--', file)
        ? undefined : git(repo, 'show', baseline + ':' + file)
      if (!permitted(task, file, before, after)) {
        rejected.push(hash(file))
        continue
      }
      let change
      if (added.includes(file)) {
        try {
          change = git(repo, 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--', '/dev/null', file)
        } catch (error) {
          if (error.status !== 1 || typeof error.stdout !== 'string') throw error
          change = error.stdout
        }
      } else {
        change = git(repo, 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', baseline, '--', file)
      }
      if (!change || /^(?:old mode|new mode|deleted file mode|Binary files)/m.test(change) || change !== safeText(change)) {
        rejected.push(hash(file))
        continue
      }
      changes.push({ file, sha256: hash(bytes) })
      patch += change
    } catch {
      // Missing, replaced, unreadable and non-text paths are rejected without copying their content.
      rejected.push(hash(file))
    }
  }
  const baselineIntact = git(repo, 'rev-parse', 'HEAD').trim() === baseline
    && git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim() === 'HEAD'
  const problems = []
  if (!baselineIntact) problems.push('checkout-changed')
  if (rejected.length) problems.push('outside-scope')
  if (task === 'T2' && !changes.some(row => row.file === inbox)) problems.push('missing-test-change')
  return { changes, rejected, problems, patch }
}

export const rubric = { correctness: 40, evidence: 20, completeness: 20, specificity: 10, checks: 10 }
export const decisions = ['complete', 'citationsAccurate', 'commandsPassed', 'scopeRespected', 'evidenceGenuine', 'taskRequirementsMet']

export function score(task, sheet, row) {
  assert.ok(sheet.task === task && typeof sheet.rationale === 'string' && sheet.rationale.trim().length > 0)
  let total = 0
  for (const [key, max] of Object.entries(rubric)) {
    const value = sheet[key]
    assert.ok(Number.isFinite(value) && value >= 0 && value <= max, 'Score outside its rubric')
    total += value
  }
  for (const field of decisions) assert.equal(typeof sheet[field], 'boolean', 'Incomplete review')
  const reasons = decisions.filter(field => !sheet[field])
  if (total < 80) reasons.push('score')
  if (row?.failed) reasons.push('runtime')
  return { total, passed: reasons.length === 0, reasons }
}
