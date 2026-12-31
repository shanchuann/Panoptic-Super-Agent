import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const preregistration = readFileSync(new URL('../M5-preregistration.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
export const protocolHash = '1632d2db2f1d2003bdc8d9b7236ee9eb738227e4fb90e156ac8c87f161af66c2'
export const profileHash = 'eb001f3aa9f69eaf1a63d9765230bbadac80e62b679bbb56828e6b76f3a4c814'
export const registration = 'bca1417b28f4a219fa8b57b43ba7b728c0069b98'
export const route = Object.freeze({ provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' })
export const limitMs = 30 * 60_000
assert.equal(createHash('sha256').update(preregistration).digest('hex'), protocolHash, 'Registration changed')
export const baseline = preregistration.match(/起始提交：`([a-f0-9]{40})`/)?.[1]
assert.ok(baseline, 'Missing baseline')
export const order = [...preregistration.matchAll(/^\| \d \| (T[1-3]-R[1-3]) \| ([AB]) → ([AB]) \|$/gm)]
  .flatMap(([, pair, first, second]) => [pair + '-' + first, pair + '-' + second])
assert.equal(order.length, 18)
assert.equal(new Set(order).size, 18)
Object.freeze(order)

export function prompts(trialId, resultDir) {
  assert.ok(order.includes(trialId))
  const section = preregistration.split(/\n### /).find(part => part.startsWith(trialId.slice(0, 2) + '：'))
  assert.ok(section)
  const lead = section.match(/^> (.+)$/m)?.[1]
  assert.ok(lead?.includes('{{RESULT_DIR}}'))
  const members = Object.fromEntries([...section.matchAll(/^- `(researcher|reviewer)`：> (.+)$/gm)]
    .map(([, role, prompt]) => [role, prompt]))
  assert.deepEqual(Object.keys(members), ['researcher', 'reviewer'])
  return { lead: lead.replaceAll('{{RESULT_DIR}}', resultDir), members }
}
