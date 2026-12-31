/** Prepare, seal, then reveal matched anonymized grading materials. Never publish private trial evidence. */
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { decisions, score } from './assessment.mjs'
import { compareArms, emptySheet, lockSheet } from './metrics.mjs'
import { privateRoot } from './formal.mjs'
import { order, protocolHash } from './protocol.mjs'
import { directory, exists, hash, json, progress, record, regular, safeText, save, saveGrade, separate } from './records.mjs'

const labels = Array.from({ length: 9 }, (_, i) => ['X', 'Y'].map(side => String(i + 1).padStart(2, '0') + '-' + side)).flat()
const unique = (one, two) => separate(one, two) && separate(two, one)

export function redact(text) {
  return safeText(text)
    .replace(/(?:[A-Z]:[\\/]|\/)(?:[^\s"'<>\\/]+[\\/]+)*superagent-m5-(?:results|trials)[\\/]+[^\s"'<>]+/gi, '[trial path]')
    .replace(/\bT[1-3]-R[1-3]-[AB]\b/gi, '[trial]')
    .replace(/(?:[a-z]:[\\/](?:users|documents and settings)[\\/]|\/(?:home|Users)\/)[^\s"'<>]+/gi, '[local path]')
    .replace(/\b(?:researcher|reviewer|teammates?|spawn_teammate|agent-team (?:arm|condition)|solo (?:arm|condition))\b/gi, '[role]')
    .replace(/\b(arm|condition|group)\s*[=:]?\s*[AB]\b/gi, '[condition]')
    .replace(/(?:[AB]\s*组|单人组|团队组|研究员|评审者|协作成员|\bm5[ab]\b)/gi, '[condition]')
}

function blind(data) {
  return redact(new TextDecoder('utf-8', { fatal: true }).decode(data))
}

async function full(root) {
  const state = await progress(root)
  assert.ok(!state.pending && state.completed.length === 18 && state.completed.every(row => !row.invalidProtocol))
  return state.completed
}

async function preparePacks(root, scorer, privateMap) {
  await full(root)
  assert.ok(!await exists(scorer) && !await exists(privateMap) && !await exists(privateMap + '.manifest.json'),
    'New grading and map paths required')
  await directory(dirname(scorer))
  await directory(dirname(privateMap))
  assert.ok(unique(root, scorer) && unique(root, privateMap) && separate(scorer, privateMap))
  const mapping = {}
  for (let index = 0; index < order.length; index += 2) {
    const flip = randomInt(2)
    mapping[labels[index]] = order[index + flip]
    mapping[labels[index + 1]] = order[index + 1 - flip]
  }
  await record(privateMap, { protocolHash, mapping })
  await mkdir(scorer)
  for (const label of labels) {
    const id = mapping[label]
    const folder = join(root, id)
    const target = join(scorer, label)
    await mkdir(target)
    const names = (await readdir(folder)).filter(name => name.startsWith('result--')).sort()
    for (const [i, name] of names.entries()) {
      const plain = name.slice('result--'.length)
      const filename = /^(?:review\.md|recommendations\.md|test-plan\.md|workspace-test\.txt|project-inbox-tests\.txt)$/.test(plain)
        ? plain : 'output-' + (i + 1) + '.txt'
      await save(join(target, filename), blind(await regular(join(folder, name))))
    }
    await save(join(target, 'final.patch'), blind(await regular(join(folder, 'final.patch'))))
    await record(join(target, 'score.json'), emptySheet(id.slice(0, 2)))
  }
  const contents = await inventory(scorer, false)
  await record(join(scorer, 'materials.json'), { protocolHash, contents })
  await record(privateMap + '.manifest.json', { contents, mapDigest: hash(await regular(privateMap)) })
}

async function inventory(scorer, graded) {
  await directory(scorer)
  assert.deepEqual((await readdir(scorer)).filter(name => name !== 'materials.json').sort(), labels)
  const contents = {}
  for (const label of labels) {
    const folder = await directory(join(scorer, label))
    const files = (await readdir(folder)).sort()
    assert.ok(files.includes('final.patch') && files.includes('score.json'))
    const digests = Object.create(null)
    for (const name of files) {
      if (name !== 'score.json') digests[name] = hash(await regular(join(folder, name)))
    }
    const sheet = await json(join(folder, 'score.json'))
    if (graded) lockSheet(sheet.task, sheet, Object.keys(digests))
    contents[label] = { task: sheet.task, digests: { ...digests }, ...(graded ? { sheet: hash(await regular(join(folder, 'score.json'))) } : {}) }
  }
  return contents
}

function ungraded(contents) {
  return Object.fromEntries(Object.entries(contents).map(([label, { task, digests }]) => [label, { task, digests }]))
}

export async function lockScores(scorer, lock) {
  assert.ok(separate(scorer, lock))
  await directory(dirname(lock))
  const contents = await inventory(scorer, true)
  assert.deepEqual(await json(join(scorer, 'materials.json')), { protocolHash, contents: ungraded(contents) },
    'Grading materials changed')
  await record(lock, { protocolHash, lockedAt: new Date().toISOString(), contents })
}

export async function verifyLock(scorer, lock) {
  const bytes = await regular(lock)
  const locked = JSON.parse(bytes.toString())
  assert.equal(locked.protocolHash, protocolHash)
  assert.deepEqual(locked.contents, await inventory(scorer, true), 'Scores changed after locking')
  assert.deepEqual(await json(join(scorer, 'materials.json')), { protocolHash, contents: ungraded(locked.contents) })
  return { ...locked, digest: hash(bytes) }
}

async function reveal(root, scorer, privateMap, lock, output) {
  assert.ok(unique(root, scorer) && [privateMap, lock, output].every(path => separate(scorer, path)))
  await directory(dirname(output))
  assert.ok(!await exists(output) && unique(root, output))
  const locked = await verifyLock(scorer, lock)
  const rows = await full(root)
  const manifest = await json(privateMap + '.manifest.json')
  assert.deepEqual(manifest.contents, ungraded(locked.contents), 'Grading materials changed')
  const mappingBytes = await regular(privateMap)
  assert.equal(manifest.mapDigest, hash(mappingBytes))
  const mapping = JSON.parse(mappingBytes.toString('utf8'))
  assert.equal(mapping.protocolHash, protocolHash)
  const grades = []
  const trials = []
  for (const [i, label] of labels.entries()) {
    const id = mapping.mapping[label]
    const pairStart = i - i % 2
    assert.ok(order.slice(pairStart, pairStart + 2).includes(id))
    const row = rows.find(item => item.id === id)
    const data = await regular(join(scorer, label, 'score.json'))
    assert.equal(locked.contents[label].sheet, hash(data))
    const sheet = JSON.parse(data.toString('utf8'))
    const [task, repeat, arm] = id.split('-')
    assert.equal(row.id, id)
    const reviewed = score(task, sheet, row)
    grades.push({ id, data })
    trials.push({ id, task, arm, repetition: Number(repeat.slice(1)), ...reviewed, execution: row.outcome, problems: row.problems,
      approvals: row.approvals ?? null, rejections: row.rejections ?? null, interventions: row.interventions,
      wallMs: row.wallMs, tokenTotals: row.tokenTotals ?? null, manual: row.manual,
      review: Object.fromEntries(decisions.map(key => [key, sheet[key]])), scoreSha256: hash(data) })
  }
  trials.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  const report = compareArms(trials)
  for (const { id, data } of grades) await saveGrade(join(root, id), data, locked.digest)
  await record(output, { protocolHash, lockSha256: locked.digest, ...report })
}

async function main(args) {
  const [mode, ...paths] = args
  const [one, two, three, four, five] = paths.map(path => resolve(path))
  if (mode === 'pack' && paths.length === 3) await preparePacks(await privateRoot(one), two, three)
  else if (mode === 'lock' && paths.length === 2) await lockScores(one, two)
  else if (mode === 'report' && paths.length === 5) await reveal(await privateRoot(one), two, three, four, five)
  else throw new Error('Expected pack, lock or report')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => {
    console.error('Cannot grade incomplete, changed or invalid materials. Keep the original evidence and check the selected stage.')
    process.exitCode = 1
  })
}
