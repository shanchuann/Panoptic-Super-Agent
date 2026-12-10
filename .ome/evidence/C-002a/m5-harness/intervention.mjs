import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { order } from './protocol.mjs'

const [directory, kind, ...words] = process.argv.slice(2)
assert.ok(directory && ['approval', 'takeover', 'clarification', 'rescue'].includes(kind) && words.length,
  'Usage: intervention.mjs <existing-trial-evidence-dir> <kind> <short-reason>')
const started = JSON.parse(await readFile(join(directory, 'started.json'), 'utf8'))
assert.ok(order.includes(started.id), 'Expected a started trial')
const path = join(directory, 'interventions.json')
const entries = JSON.parse(await readFile(path, 'utf8'))
assert.ok(Array.isArray(entries))
entries.push({ at: new Date().toISOString(), kind, note: words.join(' ') })
const draft = path + '.' + randomUUID() + '.tmp'
await writeFile(draft, JSON.stringify(entries, null, 2) + '\n', { flag: 'wx' })
await rename(draft, path)
console.log('Recorded intervention #' + entries.length)
