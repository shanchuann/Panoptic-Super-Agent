import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const preregistration = readFileSync(new URL('../M5-preregistration.md', import.meta.url), 'utf8')
export const baseline = preregistration.match(/起始提交：`([a-f0-9]{40})`/)?.[1]
assert.ok(baseline, 'Missing baseline')
export const order = [...preregistration.matchAll(/^\| \d \| (T[1-3]-R[1-3]) \| ([AB]) → ([AB]) \|$/gm)]
  .flatMap(([, pair, first, second]) => [pair + '-' + first, pair + '-' + second])
assert.equal(order.length, 18)
assert.equal(new Set(order).size, 18)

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
