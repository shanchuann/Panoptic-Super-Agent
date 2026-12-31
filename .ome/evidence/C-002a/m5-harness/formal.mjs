/** Serial operator commands. Only formal can start a request. Status and recovery have no model path. */
import assert from 'node:assert/strict'
import { lstat, mkdir, realpath, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { order, protocolHash } from './protocol.mjs'
import { executeTrial, finalize, trialPaths } from './trial.mjs'
import { configuration, directory, exclusive, exists, hash, json, progress, record, regular, separate } from './records.mjs'
import { verifyReceipt } from './readiness.mjs'
import { git, source } from './runtime.mjs'

export async function privateRoot(value) {
  assert.ok(value, 'Provide the local evidence root')
  const root = await directory(resolve(value))
  assert.ok(separate(source, root) && separate(root, source), 'Keep formal evidence outside the code checkout')
  assert.equal(basename(root), 'C-002a')
  const base = git(root, 'rev-parse', '--show-toplevel').trim()
  assert.equal(resolve(base, '.ome', 'evidence', 'C-002a'), root)
  assert.equal(git(root, 'remote').trim(), '', 'The evidence checkout must be local only')
  assert.equal(hash((await regular(join(root, 'M5-preregistration.md'))).toString().replaceAll('\r\n', '\n')), protocolHash)
  return root
}

function pidGone(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error.code === 'ESRCH') return true
    throw error
  }
}

export async function status(root) {
  const { completed, pending } = await progress(root)
  const lock = join(root, 'm5-attempts', 'running.json')
  const held = await exists(lock) ? await json(lock) : null
  return { completed: completed.length, registered: order.length, failures: completed.filter(row => row.failed).length,
    pending: pending ?? null, locked: !!held, ...(held && { controller: held.run, active: !pidGone(held.pid) }) }
}

export function authorize(env) {
  assert.ok(env.PCS_M5_FORMAL === '1' && env.PCS_LIVE_OPENCODE_GO === '1',
    'Live trials require separate operator authorization for M5 and the existing OpenCode Go endpoint')
}

export async function formal(root, receiptPath, all, signal) {
  authorize(process.env)
  const receipt = await verifyReceipt(receiptPath)
  const config = await configuration()
  const credentialSource = join(homedir(), '.pcs', '.credentials.yaml')
  const reference = await lstat(credentialSource)
  assert.ok(reference.isFile() && reference.nlink === 1 && !reference.isSymbolicLink()
    && await realpath(credentialSource) === credentialSource, 'Local PCS credential reference is unavailable')
  await exclusive(root, async history => {
    for (;;) {
      signal.throwIfAborted()
      const { completed, pending } = await progress(root)
      if (!pending) return
      assert.ok(completed.every(row => row.runner === config.runner), 'Runner changed after the first formal trial')
      assert.equal(pending.state, 'ready', 'A prepared or interrupted attempt requires explicit recovery')
      const { id } = pending
      const attempt = join(history, randomUUID())
      await mkdir(attempt)
      const stamp = { id, at: new Date().toISOString(), receipt, protocolHash }
      await record(join(attempt, 'attempt.json'), stamp)
      assert.equal(await verifyReceipt(receiptPath), receipt)
      console.log(JSON.stringify({ phase: 'preparing', position: completed.length + 1, id, protocolHash }))
      let state
      try {
        state = await executeTrial({ root, id, attempt, credentialSource, signal, receipt, config })
      } catch (error) {
        const submitted = await exists(join(root, id, 'started.json'))
        await record(join(attempt, 'failed.json'), { ...stamp, submitted, at: new Date().toISOString(),
          failure: error instanceof Error ? error.name : 'unknown' })
        throw new Error(submitted ? 'Post-claim failure. Recover without replay.' : 'Preparation failed before submission. Preserve and inspect the attempt.')
      }
      console.log(JSON.stringify({ id, outcome: state.outcome, failed: state.failed, problems: state.problems }))
      if (!all || state.invalidProtocol || state.outcome !== 'ended' || signal.aborted) return
    }
  })
}

async function preserveBeforeSend(root, id, snapshot) {
  const { repo, home, results, evidence } = trialPaths(root, id)
  assert.ok(!await exists(join(evidence, 'started.json')))
  const setup = await json(join(evidence, 'preparing.json'))
  assert.equal(setup.id, id)
  assert.equal(setup.protocolHash, protocolHash)
  const files = await directory(evidence)
  const receipt = { id, phase: 'not-submitted', snapshot, saved: [] }
  // Leave all original bytes on their current volume. Only paths admitted by this preparation can be renamed.
  for (const path of [repo, home, results, files]) {
    if (!await exists(path)) continue
    await directory(path)
    const to = join(dirname(path), basename(path) + '.before-send-' + snapshot)
    assert.ok(!await exists(to))
    await rename(path, to)
    receipt.saved.push(to)
  }
  await record(join(root, 'm5-attempts', snapshot + '.preserved.json'), receipt)
}

export async function recover(root, expected, operatorStopped) {
  assert.equal(operatorStopped, '--confirmed-stopped', 'Verify all owned processes have stopped before recovery')
  const lock = join(root, 'm5-attempts', 'running.json')
  if (await exists(lock)) {
    const held = await json(lock)
    assert.ok(pidGone(held.pid), 'An operator process is still running')
    assert.equal(held.run, expected, 'Acknowledge the specific interrupted controller')
    assert.match(held.run, /^[0-9a-f-]{36}$/)
    const abandoned = join(dirname(lock), held.run + '.abandoned.json')
    assert.ok(!await exists(abandoned))
    await rename(lock, abandoned)
  } else assert.equal(expected, '-', 'No interrupted controller lock exists')
  await exclusive(root, async (_history, snapshot) => {
    const { pending } = await progress(root)
    if (!pending || pending.state === 'ready') return
    assert.ok(pending.state !== 'invalid-protocol', 'Protocol drift cannot be repaired by retrying a trial')
    const { id } = pending
    if (pending.state === 'preparing') {
      await preserveBeforeSend(root, id, snapshot)
      return
    }
    const folder = join(root, id)
    const observation = join(folder, 'observation.json')
    if (await exists(observation)) {
      const existing = await json(observation)
      assert.ok(existing.id === id && existing.protocolHash === protocolHash)
      // An unsealed terminal file may have only part of the evidence. Preserve it, never infer success.
      await rename(observation, join(folder, 'unsealed-' + snapshot + '.json'))
    }
    await finalize(root, id, { outcome: 'interrupted' })
  })
}
