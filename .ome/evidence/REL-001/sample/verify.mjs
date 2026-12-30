/** Reconcile the two synthetic sources against the original browser downloads. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

function source(file) {
  return readFileSync(new URL(file, import.meta.url), 'utf8')
}

function table(data, header) {
  const [first, ...rows] = data.trimEnd().split(/\r?\n/u)
  assert.equal(first, header)
  const records = new Map()
  for (const row of rows) {
    assert.match(row, /^[AB],\d+,\d+$/u)
    const [batch, x, y] = row.split(',')
    assert.ok(!records.has(batch))
    records.set(batch, [Number(x), Number(y)])
  }
  assert.deepEqual([...records.keys()].sort(), ['A', 'B'])
  return records
}

function check(counts, queue, report, revision) {
  const output = table(counts, 'batch,received,completed')
  const waiting = table(queue, 'batch,waiting,excluded')
  let received = 0
  let completed = 0
  let pending = 0
  for (const [batch, [all, done]] of output) {
    const [left, excluded] = waiting.get(batch)
    if (all !== done + left + excluded) return { batch, difference: done + left + excluded - all }
    assert.equal(excluded, 0)
    assert.ok(report.includes(batch + ' received ' + String(all) + ' and completed ' + String(done)))
    assert.ok(report.includes(batch + ' has ' + String(left) + ' pending'))
    received += all
    completed += done
    pending += left
  }
  assert.ok(report.includes('Total received ' + String(received) + ', completed ' + String(completed) + ', waiting ' + String(pending)))
  assert.ok(report.includes('[counts.csv, rows 2–3]'))
  assert.ok(report.includes('[queue.csv, rows 2–3]'))
  assert.ok(report.includes('No timing data supplied.'))
  const percent = completed * 100 / received
  const calculation = String(completed) + ' / ' + String(received) + ' = ' + String(percent) + '%'
  assert.equal(report.includes(calculation), revision)
  return { received, completed, pending, percent }
}

const counts = source('counts.csv')
const queue = source('queue.csv')
const mismatch = queue.replace('B,2,0', 'B,3,0')
const versions = ['pcs-v1-c7c75fdfb276.txt', 'pcs-v2-520fcc0e184e.txt']
for (const [index, file] of versions.entries()) {
  const text = source(file)
  const digest = createHash('sha256').update(text).digest('hex')
  assert.ok(file.endsWith(digest.slice(0, 12) + '.txt'))
  const actual = check(counts, queue, text, index === 1)
  assert.deepEqual(actual, { received: 120, completed: 114, pending: 6, percent: 95 })
  const changed = check(counts, mismatch, text, index === 1)
  assert.deepEqual(changed, { batch: 'B', difference: 1 })
  assert.throws(() => check(counts, queue, text.replace('114', '115'), index === 1))
  console.log(JSON.stringify({ file, bytes: Buffer.byteLength(text), digest, actual, changed }))
}
