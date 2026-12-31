/** Windows-only M5 entry. Inspection, dry checks and recovery never submit a formal prompt. */
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { formal, privateRoot, recover, status } from './formal.mjs'
import { prepare } from './readiness.mjs'
import { baseline, order, protocolHash, registration } from './protocol.mjs'
import { exists } from './records.mjs'

async function main([mode, first, second, third, ...rest]) {
  assert.equal(process.platform, 'win32')
  assert.ok(!rest.length)
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    if (mode === 'plan') {
      const temp = join(process.env.LOCALAPPDATA, 'Temp')
      const sequence = []
      for (const id of order) {
        const repo = join(temp, 'superagent-m5-trials', id)
        const results = join(temp, 'superagent-m5-results', id)
        sequence.push({ id, alreadyExists: await exists(repo) || await exists(repo + '-home') || await exists(results) })
      }
      console.log(JSON.stringify({ baseline, registration, protocolHash, sequence }))
      return
    }
    if (['dry', 'dry-prepared', 'preflight', 'preflight-prepared'].includes(mode)) {
      assert.ok(!second && !third && (mode.endsWith('-prepared') ? !!first : !first))
      await prepare({ prepared: first, validate: mode.startsWith('preflight'), signal: controller.signal })
      return
    }
    if (!['status', 'formal', 'recover'].includes(mode)) throw new Error('Use plan, dry, preflight, status, formal or recover')
    const root = await privateRoot(first)
    if (mode === 'formal') {
      assert.ok(second && (!third || third === '--all'))
      await formal(root, second, third === '--all', controller.signal)
    } else if (mode === 'recover') await recover(root, second, third)
    console.log(JSON.stringify(await status(root)))
  } finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  }
}

main(process.argv.slice(2)).catch(error => {
  // Never echo provider errors, authenticated URLs, prompt arguments or arbitrary data from a checked file.
  const message = error instanceof Error && /^(?:Live trials require|Local check|Loopback preflight|Preparation failed|Post-claim failure|Use plan)/.test(error.message)
    ? error.message : 'The run could not proceed. Check the local preflight receipt, attempt history and workspace state.'
  console.error(message)
  process.exitCode = 1
})
