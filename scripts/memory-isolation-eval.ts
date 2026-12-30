/** Isolated local evaluation for memory weights, sharing boundaries and deletion. */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import * as Sqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import Memory, { type Config, type MemoryId, type MemoryInput } from '@deepseek-ai/dsh-memory'

const DAY = 86_400_000
const CONTEXT_WINDOW = 8192
const MAX_CONTEXT_BYTES = 2048

/** One binary acceptance check in the isolated evaluation report. */
export interface EvalCheck {
  /** Stable check name. */
  readonly name: string
  /** Whether the measured value met its target. */
  readonly pass: boolean
  /** Observed value and target. */
  readonly detail: string
}

/** Measured metrics from the isolated memory evaluation. */
export interface MemoryEvalMetrics {
  /** Mean fraction of expected facts present in the top eight results. */
  readonly recallAt8: number
  /** Fraction of stale-fact opportunities that injected content. */
  readonly staleInjectionRate: number
  /** Number of stale facts that entered explicit test contexts. */
  readonly staleFactsInjected: number
  /** Total live and raw-storage matches after forgetting or deleting a project. */
  readonly deletionHits: number
  /** Fraction of deletion checks that produced zero remaining hits. */
  readonly deletionCompleteness: number
  /** Approximate injected token share of the advertised context window. */
  readonly injectionTokenShare: number
  /** UTF-8 bytes of the measured context section. */
  readonly injectionBytes: number
  /** Configured byte budget for the measured context window. */
  readonly injectionBudgetBytes: number
  /** Number of unshared facts leaked into another project. */
  readonly crossProjectLeakCount: number
  /** Explicitly shared facts observed with a project origin marker. */
  readonly sharedOriginVisible: boolean
  /** Whether automatic injection stayed off on a default-config host. */
  readonly defaultInjectionOff: boolean
  /** Whether shadow observation recorded candidates without injecting or storing content. */
  readonly shadowContentFree: boolean
}

/** Complete, repeatable report emitted by the isolated evaluation script. */
export interface MemoryEvalReport {
  /** Stable report type. */
  readonly tool: 'memory-isolation-eval'
  /** Report schema version. */
  readonly version: 1
  /** ISO timestamp when the run started. */
  readonly generatedAt: string
  /** Wall-clock duration in milliseconds. */
  readonly durationMs: number
  /** Individual acceptance checks. */
  readonly checks: readonly EvalCheck[]
  /** Measured acceptance metrics. */
  readonly metrics: MemoryEvalMetrics
  /** Whether every acceptance check passed. */
  readonly pass: boolean
}

interface WorkspaceFixture {
  readonly root: string
  readonly path: string
  readonly dirs: Record<'alpha' | 'beta' | 'gamma' | 'delta', string>
  readonly hosts: Set<Context>
}

async function createFixture(): Promise<WorkspaceFixture> {
  const root = await mkdtemp(join(tmpdir(), 'pcs-memory-eval-'))
  const dirs = {
    alpha: join(root, 'alpha'), beta: join(root, 'beta'),
    gamma: join(root, 'gamma'), delta: join(root, 'delta'),
  }
  for (const dir of Object.values(dirs)) await mkdir(dir)
  return { root, path: join(root, 'memory-eval.sqlite'), dirs, hosts: new Set() }
}

async function disposeFixture(fixture: WorkspaceFixture): Promise<void> {
  for (const host of fixture.hosts) await host.fiber.dispose()
  fixture.hosts.clear()
  await rm(fixture.root, { recursive: true, force: true })
}

async function bootHost(fixture: WorkspaceFixture, config: Config) {
  const ctx = new Context()
  fixture.hosts.add(ctx)
  await ctx.plugin(Storage)
  await ctx.plugin(Sqlite, { path: fixture.path })
  await ctx.plugin(Domain, { backend: 'sqlite' })
  ctx.provide('sessionPersistence', { list: () => Promise.resolve([]) } as never)
  await ctx.plugin(WorkspaceRegistry)
  const registry = ctx.workspaceRegistry
  const alpha = await registry.create(fixture.dirs.alpha)
  const beta = await registry.create(fixture.dirs.beta)
  const gamma = await registry.create(fixture.dirs.gamma)
  const delta = await registry.create(fixture.dirs.delta)
  const session = await registry.projects.reserve(alpha.id)
  const foreign = await registry.projects.reserve(beta.id)
  const third = await registry.projects.reserve(gamma.id)
  const deltaSession = await registry.projects.reserve(delta.id)
  await ctx.plugin(Memory, config)
  return {
    ctx, registry, memory: ctx.memory, project: alpha.id, session,
    second: beta.id, foreign, thirdProject: gamma.id, third, delta: delta.id, deltaSession,
    async close() {
      fixture.hosts.delete(ctx)
      await ctx.fiber.dispose()
    },
  }
}

function factInput(session: MemoryInput['session'], summary: string, seq: number, extra: Partial<MemoryInput> = {}): MemoryInput {
  return { session, seq, summary, quote: 'Please remember ' + summary, kind: 'preference', ...extra }
}

function rawMemoryValues(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'u_memory_%' ORDER BY name").all()
      .map(row => String(row.name))
    return tables.flatMap(table => db.prepare('SELECT value FROM ' + table).all().map(row => String(row.value)))
  } finally {
    db.close()
  }
}

function ageFact(path: string, summary: string, at: number): void {
  const db = new DatabaseSync(path)
  try {
    const result = db.prepare("UPDATE u_memory_facts SET value = json_set(value, '$.at', ?, '$.lastUsedAt', ?) WHERE json_extract(value, '$.summary') = ?")
      .run(at, at, summary)
    if (result.changes !== 1) throw new Error('Could not age the evaluation fact: ' + summary)
  } finally {
    db.close()
  }
}

const RECALL_FACTS: readonly { kind: MemoryInput['kind']; summary: string; case: readonly [string, readonly string[]] }[] = [
  { kind: 'preference', summary: 'cadence release ships Friday', case: ['cadence release', ['cadence release ships Friday']] },
  { kind: 'constraint', summary: 'approval gate guards deployment', case: ['approval gate', ['approval gate guards deployment']] },
  { kind: 'fact', summary: 'persistence uses SQLite storage', case: ['sqlite storage', ['persistence uses SQLite storage']] },
  { kind: 'procedure', summary: 'verification runs focused tests', case: ['verification tests', ['verification runs focused tests']] },
  { kind: 'decision', summary: 'timestamps standardize on UTC', case: ['timestamps UTC', ['timestamps standardize on UTC']] },
  { kind: 'preference', summary: 'reports are written in Chinese', case: ['reports Chinese', ['reports are written in Chinese']] },
  { kind: 'fact', summary: 'cache keeps only summaries', case: ['cache summaries', ['cache keeps only summaries']] },
  { kind: 'decision', summary: 'branch names include phase2', case: ['branch phase2', ['branch names include phase2']] },
  { kind: 'preference', summary: 'editor inserts four spaces', case: ['editor four spaces', ['editor inserts four spaces']] },
  { kind: 'constraint', summary: 'login data never persists', case: ['login data', ['login data never persists']] },
  { kind: 'procedure', summary: 'review the diff before merge', case: ['review diff merge', ['review the diff before merge']] },
  { kind: 'fact', summary: 'build artifacts expire after publication', case: ['build artifacts', ['build artifacts expire after publication']] },
  { kind: 'preference', summary: 'release approval uses one owner', case: ['release approval', ['cadence release ships Friday', 'approval gate guards deployment']] },
]

/**
 * Run the isolated memory evaluation in a private temporary directory.
 * @returns Measured metrics, acceptance checks and the overall pass flag.
 */
export async function runMemoryIsolationEval(): Promise<MemoryEvalReport> {
  const startedAt = new Date()
  const fixture = await createFixture()
  try {
    const defaultHost = await bootHost(fixture, { enabled: true })
    const sentinel = await defaultHost.memory.remember(defaultHost.project, factInput(defaultHost.session, 'default injection sentinel', 1))
    const defaultInjectionOff = !defaultHost.memory.injectionEnabled
      && defaultHost.memory.context(defaultHost.project, 'default injection sentinel', CONTEXT_WINDOW) === ''
    await defaultHost.memory.forget(defaultHost.project, defaultHost.session, sentinel.id)
    await defaultHost.close()

    const shadowHost = await bootHost(fixture, { enabled: true, shadow: true })
    const shadowFact = await shadowHost.memory.remember(shadowHost.project, factInput(shadowHost.session, 'shadow sentinel xylophone', 7, { kind: 'fact' }))
    const shadowContextEmpty = shadowHost.memory.context(shadowHost.project, 'shadow sentinel xylophone', CONTEXT_WINDOW) === ''
    const shadow = await shadowHost.memory.observeShadow(shadowHost.project, shadowHost.session, 'shadow sentinel xylophone', CONTEXT_WINDOW)
    const shadowDetail = shadow === undefined
      ? 'missing observation'
      : `emptyContext=${shadowContextEmpty}, facts=${shadow.facts.includes(shadowFact.id)}, bytes=${shadow.bytes}`
    const shadowContentFree = shadow !== undefined && !shadowHost.memory.injectionEnabled && shadowHost.memory.shadowEnabled
      && shadowContextEmpty && shadow.facts.includes(shadowFact.id) && shadow.bytes > 0
      && !JSON.stringify(shadow).includes('shadow sentinel') && !JSON.stringify(shadow).includes('xylophone')
    await shadowHost.close()

    const first = await bootHost(fixture, { enabled: true, inject: true, maxHits: 8, maxContextBytes: MAX_CONTEXT_BYTES })
    const recallIds = new Map<string, MemoryId>()
    let seq = 100
    for (const entry of RECALL_FACTS) {
      const hit = await first.memory.remember(first.project, factInput(first.session, entry.summary, seq++, { kind: entry.kind }))
      recallIds.set(entry.summary, hit.id)
    }
    const staleAged = await first.memory.remember(first.project, factInput(first.session, 'injectioncheck legacy flag alpha', seq++, { kind: 'fact' }))
    const staleSpec = await first.memory.remember(first.project, factInput(first.session, 'injectioncheck speculative hint beta', seq++, {
      kind: 'scratch', source: 'agent_inferred', confidence: 0.5, stability: 'ephemeral',
    }))
    const fresh = await first.memory.remember(first.project, factInput(first.session, 'injectioncheck fresh rollout guidance', seq++, { kind: 'preference' }))
    const privateFact = await first.memory.remember(first.project, factInput(first.session, 'alpha exclusivity zircon marker', seq++, { kind: 'fact' }))
    const deltaFact = await first.memory.remember(first.delta, factInput(first.deltaSession, 'delta transfer beryl marker', 2, { kind: 'fact' }))
    await first.memory.share(first.delta, first.deltaSession, deltaFact.id, first.second)
    const staleAgedAt = Date.now() - 400 * DAY
    await first.close()
    ageFact(fixture.path, 'injectioncheck legacy flag alpha', staleAgedAt)

    const host = await bootHost(fixture, { enabled: true, inject: true, maxHits: 8, maxContextBytes: MAX_CONTEXT_BYTES })
    const { memory, project, session, second, thirdProject, registry } = host

    let matched = 0
    let expected = 0
    for (const entry of RECALL_FACTS) {
      const [query, summaries] = entry.case
      const hits = memory.recall(project, query).slice(0, 8)
      const ids = new Set(hits.map(hit => hit.id))
      for (const summary of summaries) {
        expected++
        const id = recallIds.get(summary)
        if (id !== undefined && ids.has(id)) matched++
      }
    }
    const recallAt8 = expected === 0 ? 0 : matched / expected

    const staleCombined = memory.context(project, 'injectioncheck', CONTEXT_WINDOW)
    const staleAgedOnly = memory.context(project, 'legacy flag alpha', CONTEXT_WINDOW)
    const staleSpecOnly = memory.context(project, 'speculative hint beta', CONTEXT_WINDOW)
    const staleMarkers = ['legacy flag alpha', 'speculative hint beta']
    let staleFactsInjected = 0
    let staleOpportunities = 0
    for (const text of [staleCombined, staleAgedOnly, staleSpecOnly]) {
      for (const marker of staleMarkers) {
        staleOpportunities++
        if (text.includes(marker)) staleFactsInjected++
      }
    }
    const staleInjectionRate = staleOpportunities === 0 ? 0 : staleFactsInjected / staleOpportunities

    const injectionBytes = Buffer.byteLength(staleCombined)
    const injectionBudgetBytes = Math.min(MAX_CONTEXT_BYTES, Math.floor(CONTEXT_WINDOW * 0.15))
    const injectionTokenShare = Math.ceil(injectionBytes / 4) / CONTEXT_WINDOW

    let crossProjectLeakCount = 0
    for (const viewer of [second, thirdProject]) {
      for (const query of ['zircon', 'cadence release', 'staleobsolescence']) {
        crossProjectLeakCount += memory.recall(viewer, query).length
      }
      if (memory.get(viewer, privateFact.id) !== undefined) crossProjectLeakCount++
      if (memory.evidence(viewer, privateFact.evidence_id) !== undefined) crossProjectLeakCount++
      if (memory.context(viewer, 'zircon', CONTEXT_WINDOW).includes('zircon')) crossProjectLeakCount++
    }

    const share = await memory.share(project, session, privateFact.id, second)
    const sharedHit = memory.recall(second, 'zircon')
    const sharedOrigin = sharedHit.length === 1 ? sharedHit[0]?.origin : undefined
    const sharedOriginVisible = sharedOrigin !== undefined
      && sharedOrigin.project === project
      && sharedOrigin.fact === privateFact.id
      && sharedOrigin.share === share.id
      && memory.get(second, privateFact.id)?.origin?.project === project
      && memory.evidence(second, privateFact.evidence_id)?.origin?.project === project
      && memory.context(second, 'zircon', CONTEXT_WINDOW).includes('source_project')
    const sharedGammaLeak = memory.recall(thirdProject, 'zircon').length
      + (memory.get(thirdProject, privateFact.id) === undefined ? 0 : 1)
    await memory.unshare(project, session, share.id)
    const unsharedBetaHits = memory.recall(second, 'zircon').length
      + (memory.get(second, privateFact.id) === undefined ? 0 : 1)
      + (memory.evidence(second, privateFact.evidence_id) === undefined ? 0 : 1)
      + (memory.context(second, 'zircon', CONTEXT_WINDOW).includes('zircon') ? 1 : 0)

    const agedView = memory.describe(project, staleAged.id)
    const speculativeView = memory.describe(project, staleSpec.id)
    const stalePolicyObserved = agedView !== undefined && speculativeView !== undefined
      && agedView.stale && agedView.weight < agedView.importance && speculativeView.stale

    const shareAgain = await memory.share(project, session, privateFact.id, second)
    await memory.forget(project, session, privateFact.id)
    let deletionHits = 0
    let deletionChecks = 0
    const recordDeletion = (hit: boolean | number) => {
      deletionChecks++
      if (typeof hit === 'number') deletionHits += hit
      else if (hit) deletionHits++
    }
    recordDeletion(memory.recall(project, 'zircon').length + memory.recall(second, 'zircon').length)
    recordDeletion(memory.get(project, privateFact.id) !== undefined)
    recordDeletion(memory.get(second, privateFact.id) !== undefined)
    recordDeletion(memory.evidence(second, privateFact.evidence_id) !== undefined)
    recordDeletion(memory.context(project, 'zircon', CONTEXT_WINDOW).includes('zircon'))
    recordDeletion(memory.context(second, 'zircon', CONTEXT_WINDOW).includes('zircon'))
    recordDeletion(memory.shares(project, session).some(row => row.id === shareAgain.id))

    await registry.projects.deleteProject(host.delta)
    recordDeletion(memory.recall(second, 'beryl').length)
    recordDeletion(memory.context(second, 'beryl', CONTEXT_WINDOW).includes('beryl'))
    await host.close()

    const raw = rawMemoryValues(fixture.path)
    const rawText = raw.join('\n')
    const rawDeletionHits = (rawText.match(/zircon/g)?.length ?? 0) + (rawText.match(/beryl/g)?.length ?? 0)
    recordDeletion(rawDeletionHits)
    const deletionCompleteness = deletionHits === 0 ? 1 : 0

    const freshPresent = staleCombined.includes(fresh.evidence_id)
    const agedDetail = agedView === undefined ? 'missing' : agedView.weight.toFixed(4)
    const checks: EvalCheck[] = [
      { name: 'recall@8', pass: recallAt8 >= 0.8, detail: `${recallAt8.toFixed(4)} >= 0.80 (${matched}/${expected})` },
      { name: 'stale-injection', pass: staleInjectionRate <= 0.05, detail: `${staleInjectionRate.toFixed(4)} <= 0.05 (${staleFactsInjected}/${staleOpportunities})` },
      { name: 'deletion-completeness', pass: deletionHits === 0, detail: `${deletionHits} hits; ${deletionChecks} checks, raw=${rawDeletionHits}` },
      { name: 'injection-token-share', pass: injectionTokenShare <= 0.15 && injectionBytes <= injectionBudgetBytes, detail: `${injectionTokenShare.toFixed(4)} <= 0.15; ${injectionBytes} bytes <= ${injectionBudgetBytes}` },
      { name: 'cross-project-refusal', pass: crossProjectLeakCount === 0, detail: `${crossProjectLeakCount} unshared leaks` },
      { name: 'explicit-share-origin', pass: sharedOriginVisible && sharedGammaLeak === 0 && unsharedBetaHits === 0, detail: `origin=${sharedOriginVisible}, gammaLeak=${sharedGammaLeak}, unsharedHits=${unsharedBetaHits}` },
      { name: 'default-injection-off', pass: defaultInjectionOff, detail: 'inject default=false and context empty' },
      { name: 'fresh-injection-present', pass: freshPresent, detail: `fresh evidence_id present=${freshPresent}` },
      { name: 'aged-and-stale-detected', pass: stalePolicyObserved, detail: `aged weight=${agedDetail}, speculative stale=${speculativeView?.stale ?? 'missing'}` },
      { name: 'shadow-content-free', pass: shadowContentFree, detail: shadowDetail },
    ]
    const pass = checks.every(check => check.pass)
    return {
      tool: 'memory-isolation-eval',
      version: 1,
      generatedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      checks,
      metrics: {
        recallAt8, staleInjectionRate, staleFactsInjected, deletionHits, deletionCompleteness,
        injectionTokenShare, injectionBytes, injectionBudgetBytes, crossProjectLeakCount,
        sharedOriginVisible, defaultInjectionOff, shadowContentFree,
      },
      pass,
    }
  } finally {
    await disposeFixture(fixture)
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const outIndex = args.indexOf('--out')
  const out = outIndex >= 0 ? args[outIndex + 1] : undefined
  const report = await runMemoryIsolationEval()
  const text = JSON.stringify(report, null, 2) + '\n'
  if (out !== undefined) await writeFile(out, text, 'utf8')
  process.stdout.write(text)
  if (!report.pass) process.exitCode = 1
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    process.stderr.write((error instanceof Error ? error.stack ?? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}
