/** Synthetic examples only. No trial workspace, frozen question, credentials or remote provider. */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { assessSessions, decisions, permitted, rubric, score } from './assessment.mjs'
import { authorize, recover } from './formal.mjs'
import { verifyDispatch } from './members.mjs'
import { compareArms, emptySheet, lockSheet } from './metrics.mjs'
import { protocolHash, route } from './protocol.mjs'
import { approvalPairs, readSessions, readyToSubmit, sessionObservations, workspaceOnly } from './observations.mjs'
import { assertArms, assertReady } from './readiness.mjs'
import { directory, exclusive, hash, json, record, save, saveGrade, seal, separate, verifySeal } from './records.mjs'
import { lockScores, redact, verifyLock } from './score-pack.mjs'
import { archiveResults, confirmFlush, monitor } from './trial.mjs'

const fresh = () => mkdtemp(join(tmpdir(), 'pcs-harness-synthetic-'))
const session = (id, depth = 0) => ({
  id, depth, requests: [{ ...route }], usage: [{ totalTokens: 14, inputTokens: 8, outputTokens: 6 }],
  usageComplete: true, torn: false, titleUsageAvailable: true, turnsStarted: 1, turnsEnded: ['completed'],
  presets: depth ? [] : ['workspace-write'], sandboxModes: ['workspace-write'], approvalPolicies: [depth ? 'never' : 'ask'],
  approvalsPaired: true, approved: 1, rejected: 0, approvalsAsked: 1, approvalsDecided: 1,
})

test('a clean Lead and its delegated members need explicit, consistent effective permissions', () => {
  const lead = { ...session('lead'), messages: 0, turnsStarted: 0, turnsEnded: [], requests: [],
    approvalsAsked: 0, approvalsDecided: 0, approved: 0 }
  const member = session('child', 1)
  assert.equal(readyToSubmit([lead]), true)
  assert.equal(workspaceOnly(member), true)
  assert.equal(readyToSubmit([lead, member]), false)
  for (const change of [{ presets: [] }, { approvalPolicies: ['never'] }, { sandboxModes: [] },
    { sandboxModes: ['workspace-write', 'danger-full-access'] }, { requests: [route] }, { torn: true },
    { titleUsageAvailable: false }, { approvalsAsked: 1 }, { messages: 1 }]) {
    assert.equal(readyToSubmit([{ ...lead, ...change }]), false)
  }
  for (const change of [{ sandboxModes: [] }, { approvalPolicies: [] }, { approvalPolicies: ['ask'] }]) {
    assert.equal(workspaceOnly({ ...member, ...change }), false)
  }
})

test('mismatched approval identities never count as settled, even with equal totals', () => {
  const ask = id => ({ type: 'approval/asked', data: { id } })
  const close = (id, outcome = 'rejected') => ({ type: 'approval/decided', data: { id, outcome } })
  assert.equal(approvalPairs([ask('a'), ask('b'), close('b'), close('a', 'allowed-once')]), true)
  for (const history of [[ask('a')], [ask('a'), close('b')], [close('a'), ask('a')], [ask('a'), close('a', 'invalid')],
    [ask('a'), close('a'), ask('a'), close('a')], [ask('a'), close('a'), close('a')]]) {
    assert.equal(approvalPairs(history), false)
  }
  assert.ok(assessSessions([{ ...session('lead'), approvalsPaired: false }], 'A').problems.includes('approval-pairs'))
})

test('an interrupted stop requires the durable abort and every earlier event', () => {
  const before = [{ id: 'sample', eventSeqs: [0, 1] }]
  const after = [{ ...session('sample'), turnsEnded: ['aborted'], eventSeqs: [0, 1, 2] }]
  const stopped = { before, started: performance.now(), stopRequested: true, durableStop: true }
  assert.equal(confirmFlush(stopped, after).durableStop, true)
  for (const change of [{ turnsEnded: [] }, { turnsEnded: ['completed'] }, { eventSeqs: [0] }, { torn: true }]) {
    const result = confirmFlush(stopped, [{ ...after[0], ...change }])
    assert.equal(result.durableStop, false)
  }
  assert.equal(confirmFlush(stopped, []).lostEvents, 2)
})

test('the controller reads a closed journal as data and flags ambiguous or incomplete records', async () => {
  const home = await fresh()
  const root = join(home, 'sessions')
  await mkdir(root)
  const file = join(root, 'session.v4.jsonl')
  const rows = [
    { type: 'session', version: 4, id: 'synthetic', delegationDepth: 0 },
    { type: 'user/message', seq: 0, data: { content: 'never export me' } },
    { type: 'turn/start', seq: 1, data: {} },
    { type: 'request/header', seq: 2, data: { header: { config: { ...route, unrelated: 'never export me' } } } },
    { type: 'assistant/message', seq: 3, data: { usage: { totalTokens: 9 } } },
    { type: 'turn/end', seq: 4, data: { reason: { kind: 'completed' } } },
  ]
  const raw = rows.map(row => JSON.stringify(row)).join('\n')
  await save(file, raw + '\n')
  const observations = await sessionObservations(home)
  assert.equal(assessSessions(observations, 'A').tokenTotals.totalTokens, 9)
  assert.doesNotMatch(JSON.stringify(observations), /never export me/)
  await writeFile(file, raw)
  assert.equal((await readSessions(home))[0].torn, true)
  await writeFile(file, raw.replace('"seq":2', '"seq":1') + '\n')
  await assert.rejects(readSessions(home), /Ambiguous/)
})

test('blind inventory rejects changed files before locking and changed rationale after locking', async () => {
  const root = await fresh()
  const scorer = join(root, 'scorer')
  const lock = join(root, 'locked.json')
  await mkdir(scorer)
  const sheet = { ...emptySheet('T1'), ...rubric, ...Object.fromEntries(decisions.map(key => [key, false])),
    rationale: 'Synthetic missing material.' }
  const contents = {}
  for (let index = 1; index <= 9; index++) {
    for (const side of ['X', 'Y']) {
      const name = '0' + index + '-' + side
      const folder = join(scorer, name)
      await mkdir(folder)
      await save(join(folder, 'final.patch'), 'sample')
      await record(join(folder, 'score.json'), sheet)
      contents[name] = { task: sheet.task, digests: { 'final.patch': hash('sample') } }
    }
  }
  await record(join(scorer, 'materials.json'), { protocolHash, contents })
  const file = join(scorer, '01-X', 'final.patch')
  await writeFile(file, 'changed')
  await assert.rejects(lockScores(scorer, lock), /materials changed/)
  await writeFile(file, 'sample')
  await lockScores(scorer, lock)
  assert.equal((await verifyLock(scorer, lock)).digest, hash(await readFile(lock)))
  await assert.rejects(lockScores(scorer, lock), { code: 'EEXIST' })
  const form = join(scorer, '01-X', 'score.json')
  const data = await readFile(form)
  const run = join(root, 'sample')
  await mkdir(run)
  await save(join(run, 'receipt.txt'), 'unchanged')
  const original = await seal(run)
  await record(join(run, 'seal.json'), original)
  const digest = hash(await readFile(lock))
  await saveGrade(run, data, digest)
  await saveGrade(run, data, digest)
  assert.deepEqual(await verifySeal(run), original)
  await writeFile(form, JSON.stringify({ ...sheet, rationale: 'modified after grading' }))
  await assert.rejects(verifyLock(scorer, lock), /changed after locking/)
  await assert.rejects(saveGrade(run, await readFile(form), digest), /different grade/)
  const saved = join(run, 'score.json')
  const grade = await json(saved)
  grade.sheet.rationale = 'changed after archive'
  await writeFile(saved, JSON.stringify(grade))
  await assert.rejects(verifySeal(run), /Archived score changed/)
})

test('two separate opt-ins are required even if the route has credentials', () => {
  const operator = { PCS_M5_FORMAL: '1' }
  const endpoint = { PCS_LIVE_OPENCODE_GO: '1' }
  for (const env of [{}, operator, endpoint, { ...endpoint, PCS_M5_FORMAL: 'true' }]) {
    assert.throws(() => authorize(env), /Live trials require/)
  }
  authorize({ ...operator, ...endpoint })
})

test('missing or incomplete usage stays unknown across the entire team and causes failure', () => {
  const group = [session('lead'), session('one', 1), session('two', 1)]
  const valid = assessSessions(group, 'B')
  assert.deepEqual(valid.problems, [])
  assert.equal(valid.tokenTotals.totalTokens, 42)
  assert.equal(valid.tokenTotals.cacheReadTokens, null)
  assert.equal(valid.approvals, 3)
  for (const change of [{ usage: [] }, { torn: true }, { titleUsageAvailable: false }, { usageComplete: false },
    { usage: [{ totalTokens: -2 }] }]) {
    const result = assessSessions([...group.slice(0, 2), { ...group[2], ...change }], 'B')
    assert.ok(result.problems.includes('missing-usage'))
    assert.equal(result.tokenTotals.totalTokens, null)
  }
  assert.ok(assessSessions(group.slice(0, 2), 'B').problems.includes('session-count'))
  assert.ok(assessSessions(group, 'A').problems.includes('session-count'))
  for (const change of [{ presets: ['full-access'] }, { requests: [{ ...route, reasoningEffort: 'low' }] }]) {
    assert.equal(assessSessions([{ ...session('only'), ...change }], 'A').mismatch, true)
  }
})

test('dispatch requires fresh, distinct sessions with an exact delivered first message', () => {
  const expected = { researcher: 'Synthetic north', reviewer: 'Synthetic south' }
  const calls = []
  const members = Object.entries(expected).map(([name, prompt], index) => {
    const id = 'sample' + index
    calls.push({ type: 'tool/call', data: { name: 'spawn_teammate', arguments: JSON.stringify({ name, prompt }) } },
      { type: 'team/member', data: { member: { phase: 'active', name, id } } })
    return { header: { id, delegationDepth: 1 }, events: [
      { type: 'agent/inbox/spliced', data: { inserted: [{ id }] } },
      { type: 'user/message', data: { id, source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] } },
    ] }
  })
  const rows = [{ header: { id: 'controller', delegationDepth: 0 }, events: calls }, ...members]
  assert.equal(verifyDispatch(rows, expected).exact, true)
  for (const change of [
    group => { group[1].header.isSeeded = true },
    group => { group[2].events[1].data.content[0].text += ' ' },
    group => { group[0].events[3].data.member.id = group[1].header.id },
    group => { group[0].events.push(group[0].events[0]) },
    group => { group[1].events.unshift({ type: 'user/message', data: { id: 'earlier', content: [] } }) },
  ]) {
    const group = structuredClone(rows)
    change(group)
    assert.throws(() => verifyDispatch(group, expected))
  }
})

test('route, stop receipts and both negative controls are required before starting a trial', () => {
  const common = { workspaceOnly: true, approvalsPaired: true, localRequests: 1, realRequests: 0, titleUsageAvailable: true, approvalsAsked: 0, portReleased: true }
  const arms = ['A', 'B'].map(arm => ({ arm, startupMs: 20, registrationMs: 10, httpStatus: 200, workspaceRegistered: true,
    modelRequests: 0, workspaceOnly: true, submittedPrompts: 0, titleUsageAvailable: true, portReleased: true }))
  assertArms(arms)
  assert.throws(() => assertArms([arms[0], { ...arms[1], submittedPrompts: 1 }]))
  assert.throws(() => assertArms(arms.slice(1)))
  assert.throws(() => assertArms([arms[0], { ...arms[1], workspaceOnly: false }]))
  const checks = [
    { validation: 'tree', parentExited: true, childExited: true },
    ...['A', 'B'].map(arm => ({ ...common, validation: 'route-' + arm.toLowerCase(), permission: 'workspace-write',
      arm, route: { ...route }, usageComplete: true, turnEndReasons: ['completed'] })),
    { ...common, validation: 'dispatch', exact: true, negativeControl: 'rejected changed reviewer prompt',
      members: ['researcher', 'reviewer'], turnEndReasons: ['completed', 'completed', 'completed'] },
    { ...common, validation: 'write-inside', wrote: true, archiveVerified: true, turnEndReasons: ['completed'] },
    { ...common, validation: 'write', approvalPresented: true, rejected: 1, approved: 0, wrote: false,
      absent: true, settled: true, approvalsAsked: 1, turnEndReasons: ['completed'] },
    { ...common, validation: 'stop', stopRequested: true, durableStop: true, lostEvents: 0, turnEndReasons: ['aborted'] },
  ]
  assertReady(checks)
  for (const [index, change] of [[0, { childExited: false }], [1, { realRequests: 1 }], [2, { route: {} }],
    [2, { workspaceOnly: false }], [5, { approvalsPaired: false }], [3, { negativeControl: '' }], [4, { approvalsAsked: 1 }], [5, { rejected: 0 }], [5, { absent: false }],
    [6, { lostEvents: 1 }], [6, { portReleased: false }], [6, { turnEndReasons: ['completed'] }]]) {
    const other = structuredClone(checks)
    Object.assign(other[index], change)
    assert.throws(() => assertReady(other))
  }
})

test('a submitted action is never retried when the receipt is lost, cancelled or late', async () => {
  for (const action of ['unknown', 'late', 'cancel', 'host']) {
    const controller = new AbortController()
    let clicks = 0
    const pending = new Promise(() => {})
    const send = { click: async () => {
      clicks++
      if (action === 'unknown') throw new Error('no receipt')
      if (action === 'cancel') controller.abort()
      await pending
    } }
    const hold = setTimeout(() => {}, 2000)
    try {
      const result = await monitor({
        page: { getByRole: () => ({}) }, send, repo: '', home: '', count: 1, signal: controller.signal,
        duration: action === 'late' ? 10 : 2000, start: performance.now(),
        host: { exited: action === 'host' ? Promise.resolve() : pending },
      })
      assert.equal(clicks, 1)
      assert.equal(result.outcome, { unknown: 'request-unknown', cancel: 'cancelled', late: 'timeout', host: 'host-exit' }[action])
    } finally { clearTimeout(hold) }
  }
})

test('append-only evidence rejects rewrites, concurrent controllers, active recovery and altered seals', async () => {
  const root = await fresh()
  assert.ok(!separate(root, join(root, 'nested')))
  assert.ok(separate(root, root + '-neighbor'))
  await directory(root)
  await exclusive(root, async (history, run) => {
    assert.equal((await json(join(history, 'running.json'))).run, run)
    await assert.rejects(exclusive(root, () => assert.fail('concurrent controller')), { code: 'EEXIST' })
    await assert.rejects(recover(root, run, '--confirmed-stopped'), /still running/)
  })
  const folder = join(root, 'sample')
  await mkdir(folder)
  const file = join(folder, 'summary.txt')
  await save(file, 'receipt')
  await assert.rejects(save(file, 'new'), { code: 'EEXIST' })
  await record(join(folder, 'seal.json'), await seal(folder))
  assert.equal((await verifySeal(folder))['summary.txt'], hash('receipt'))
  await writeFile(file, 'changed')
  await assert.rejects(verifySeal(folder), /Evidence changed/)
})

test('archives only unmodified local text, returning identical bytes after an interrupted copy', async () => {
  const root = await fresh()
  const from = join(root, 'results')
  const to = join(root, 'archive')
  await mkdir(from)
  await mkdir(to)
  await save(join(from, 'result.md'), 'Fixture output')
  assert.deepEqual(await archiveResults(from, to), ['result.md'])
  assert.equal(await readFile(join(to, 'result.md'), 'utf8'), 'Fixture output')
  await assert.rejects(archiveResults(from, to), { code: 'EEXIST' })
  assert.deepEqual(await archiveResults(from, to, true), ['result.md'])
  await save(join(from, 'other.txt'), 'https://localhost/test?example=placeholder')
  await assert.rejects(archiveResults(from, to, true), /sensitive result/)
  assert.deepEqual(await readdir(to), ['result.md'])
  const clean = redact('C:\\Users\\Fixture\\work.txt and https://localhost/x?example=fake and reviewer in condition B')
  assert.doesNotMatch(clean, /Fixture|localhost|reviewer|condition B/)
})

test('documentation scope excludes executable edits, strings, untracked source and unrelated files', () => {
  const file = 'packages/experimental/client-ui-agent-team/src/example.ts'
  const statement = 'export const note = "/** text */"\n'
  assert.equal(permitted('T3', file, statement, '/** Summary. */\n' + statement), true)
  for (const after of [statement.replace('text', 'different'), '/* ordinary */\n' + statement,
    '/** Summary. */\nexport const note = 2\n', '// @ts-ignore\n' + statement]) {
    assert.equal(permitted('T3', file, statement, after), false)
  }
  assert.equal(permitted('T3', file, undefined, statement), false)
  assert.equal(permitted('T3', 'elsewhere/example.ts', statement, statement), false)
  assert.equal(permitted('T1', file, statement, statement), false)
  assert.equal(permitted('T2', 'packages/client/ui-workspace/tests/project-inbox.client.spec.tsx', statement, statement), true)
})

test('a locked pass needs all components, commands, mandatory evidence and runtime success', () => {
  const sheet = { ...emptySheet('T1'), ...rubric, ...Object.fromEntries(decisions.map(key => [key, true])),
    commandEvidence: [{ file: 'workspace-test.txt', exit: 0 }], rationale: 'Synthetic scoring check.' }
  const files = [...sheet.required]
  assert.equal(lockSheet('T1', sheet, files).passed, true)
  assert.equal(lockSheet('T1', { ...sheet, correctness: 20 }, files).passed, true)
  assert.equal(lockSheet('T1', { ...sheet, correctness: 19 }, files).passed, false)
  assert.equal(lockSheet('T1', { ...sheet, evidenceGenuine: false }, files).passed, false)
  assert.equal(score('T1', sheet, { failed: true }).passed, false)
  for (const change of [{ task: 'T3' }, { evidence: 25 }, { correctness: null }, { commandsPassed: null },
    { commandEvidence: [{ file: 'workspace-test.txt', exit: 1 }] }, { rationale: '' }, { extra: 1 }]) {
    assert.throws(() => lockSheet('T1', { ...sheet, ...change }, files))
  }
  assert.throws(() => lockSheet('T1', sheet, []))
})

function samples() {
  return ['alpha', 'beta', 'gamma'].flatMap(task => ['A', 'B'].flatMap(arm => [1, 2, 3].map(repetition =>
    ({ id: [task, arm, repetition].join('.'), task, arm, repetition, passed: true, interventions: 0, approvals: 0,
      rejections: 0, wallMs: arm === 'A' ? 1000 : 700, tokenTotals: { totalTokens: 10 } }))))
}

test('pass cubed requires all repetitions, retains outliers, and never imputes missing values', () => {
  const rows = samples()
  const equal = compareArms(rows)
  assert.equal(equal.timeGate, true)
  assert.equal(equal.gainPp, 0)
  assert.equal(equal.reliabilityGate, false)
  assert.equal(equal.team.tokenTotals.totalTokens, 90)
  assert.equal(equal.team.tokenTotals.cacheWriteTokens, null)
  const fastest = rows.find(row => row.arm === 'B')
  fastest.interventions++
  fastest.wallMs = 9999
  assert.equal(compareArms(rows).recommended, false)
  rows[0].passed = false
  const gain = compareArms(rows)
  assert.equal(gain.solo.meanPass3, 2 / 3)
  assert.equal(gain.team.meanPass3, 1)
  assert.ok(Math.abs(gain.gainPp - 100 / 3) < 1e-10)
  assert.equal(gain.reliabilityGate, true)
  assert.equal(gain.team.medianMs, 700)
  assert.equal(gain.team.wallMs, 9999 + 8 * 700)
  fastest.wallMs = null
  assert.equal(compareArms(rows).speedup, null)
  assert.equal(compareArms(rows).timeGate, false)
  fastest.tokenTotals = null
  assert.equal(compareArms(rows).team.tokenTotals.totalTokens, null)
  const slower = samples().map(row => row.arm === 'B' ? { ...row, wallMs: 701 } : row)
  assert.equal(compareArms(slower).timeGate, false)
  assert.throws(() => compareArms(rows.slice(1)))
  assert.throws(() => compareArms([...rows.slice(1), rows[1]]))
  assert.throws(() => compareArms([{ ...rows[0], repetition: 2 }, ...rows.slice(1)]))
})
