/** One immutable note per operator action. A late note cannot silently rewrite an evaluated trial. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { order } from './protocol.mjs'
import { directory, exists, json, record, safeText } from './records.mjs'

const [folder, kind, ...words] = process.argv.slice(2)
const note = words.join(' ').trim()
assert.ok(folder && ['approval', 'takeover', 'clarification', 'rescue'].includes(kind)
  && note && note.length <= 600 && note === safeText(note), 'An active trial, action and non-sensitive reason are required')
await directory(folder)
const started = await json(join(folder, 'started.json'))
assert.ok(order.includes(started.id) && !await exists(join(folder, 'ended.json')), 'This trial is not active')
await record(join(folder, 'intervention-' + randomUUID() + '.json'), { at: new Date().toISOString(), kind, note })
console.log('Intervention recorded')
