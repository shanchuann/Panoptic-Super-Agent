/** Watch the isolated CLI recovery checkpoint and stop only this test Host. */
import { existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'

export const name = 'pcs-data-recovery-fixture'
export const inject = ['workspaceRegistry', 'sessionController', 'sessionQuery', 'memory', 'appReady', 'appExit']

/**
 * Exercise an unclean exit of the test process after durable versions become readable.
 * @param ctx - The launched Web profile.
 * @param config - Independent fixture home and expected project identity.
 */
export function apply(ctx, config) {
  if (process.env.PCS_RECOVERY_FIXTURE !== config.root || process.env.PCS_HOME !== resolve(config.root, 'recovered')
    || !['crash', 'reopen'].includes(config.mode)) throw new Error('Unexpected recovery fixture')
  const timeout = setTimeout(() => ctx.appExit(51), 60_000)
  ctx.effect(() => () => { clearTimeout(timeout) })
  ctx.effect(() => ctx.appReady.onReady(() => {
    void inspect(ctx, config).catch(() => ctx.appExit(52))
  }))
}

async function inspect(ctx, { root, mode, id, sessionId }) {
  const record = ctx.workspaceRegistry.projects.readProject(id)
  if (record?.sessionId !== sessionId) return ctx.appExit(53)
  const log = await ctx.sessionQuery.readSession(sessionId)
  const checks = []
  for (const item of record.artifacts) {
    const version = await ctx.sessionController.projectArtifact({ workspaceId: id, artifactId: item.id }, new AbortController().signal)
    if (version.kind !== 'ready') return ctx.appExit(54)
    checks.push(createHash('sha256').update(version.text).digest('hex'))
  }
  const receipt = {
    tasks: record.tasks.length, runs: record.runs.length, versions: record.artifacts.length, writes: record.operations.length,
    committed: record.operations.filter(item => item.state === 'committed').length, audit: record.audit.length, events: log.events.length,
    memories: ctx.memory.recall(id, '').length, lastSha256: checks.at(-1), ready: checks.length,
    recordHash: createHash('sha256').update(JSON.stringify(record)).digest('hex'),
  }
  writeFileSync(join(root, mode + '.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' })
  if (mode === 'reopen') return ctx.appExit(0)
  writeFileSync(join(root, 'active'), String(process.pid), { flag: 'wx' })
  const timer = setInterval(() => {
    if (!existsSync(join(root, 'stop'))) return
    clearInterval(timer)
    writeFileSync(join(root, 'interrupting'), 'after read', { flag: 'wx' })
    process.kill(process.pid, 'SIGKILL')
  }, 50)
  ctx.effect(() => () => { clearInterval(timer) })
}
