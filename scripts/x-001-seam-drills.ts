/**
 * X-001 seam contract drills: swap tool providers, swap sandbox providers,
 * replace the memory storage backend, and check project export-format
 * acceptance/refusal. Every drill runs offline against temporary storage and
 * exercises the real service layer; no product source is modified.
 */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as Sqlite from '@deepseek-ai/dsh-storage-sqlite'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry, { WorkspaceId, decodeHistory, ProjectCommandError } from '@deepseek-ai/dsh-workspace'
import Memory, { type Config as MemoryConfig, type MemoryId, type MemoryInput } from '@deepseek-ai/dsh-memory'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import LocalSandboxProvider from '@deepseek-ai/dsh-sandbox-local'
import { SandboxPwshExecutor } from '@deepseek-ai/dsh-pwsh-sandbox'
import type { SandboxProvider } from '@deepseek-ai/dsh-sandbox'

const TOOL_PROVIDER_SCRIPTS = ['scripts/drill/providers/tool-alpha.ts', 'scripts/drill/providers/tool-beta.ts'] as const
const SANDBOX_BETA = 'scripts/drill/providers/sandbox-beta.ts'
const SANDBOX_RUNNER = 'scripts/drill/providers/sandbox-runner.mjs'
const TOOL_KERNEL_SOURCE = 'packages/core/tools/src/index.ts'
const SANDBOX_KERNEL_SOURCE = 'packages/sandbox/sandbox/src/index.ts'
const SANDBOX_CONSUMER_SOURCE = 'packages/shell/pwsh-sandbox/src/index.ts'
const MEMORY_SERVICE_SOURCE = 'packages/workspace/memory/src/index.ts'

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

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

async function sourceHash(root: string, relative: string): Promise<string> {
  return sha256(await readFile(resolve(root, relative), 'utf8'))
}

function resultText(result: ToolExecutionResult): string {
  return result.content.map(block => block.type === 'text' ? block.text : '').join('')
}

/** One tool-provider side observed through the shared tool registry. */
export interface ToolProviderSide {
  /** Provider plugin script mounted for this side. */
  providerScript: string
  /** Tool names registered by the provider. */
  registered: string[]
  /** Tool names visible through `ctx.tools.schemas()`. */
  catalog: string[]
  /** Tool names assembled into the system prompt. */
  promptCatalog: string[]
  /** Text returned by the shared probe tool. */
  echoResponse: string
  /** Whether a pre-execute permission policy denied a disallowed probe call. */
  permissionDenied: boolean
  /** Model-facing text of the denied call. */
  permissionMessage: string
}

/** Evidence that tool providers swap without kernel changes. */
export interface ToolProviderDrill {
  changedConfigurationField: 'tool-provider plugin'
  sides: [ToolProviderSide, ToolProviderSide]
  kernelSource: string
  kernelSourceSha256Before: string
  kernelSourceSha256After: string
}

async function callTool(ctx: Context, callId: string, name: string, args: Record<string, string>): Promise<ToolExecutionResult> {
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId(callId), name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal,
  })
  const outcome = batch.results[0]
  if (outcome === undefined) throw new Error('tool executor returned no result for ' + name)
  return outcome.result
}

async function observeToolProvider(ctx: Context, root: string, script: string): Promise<ToolProviderSide> {
  const plugin = await import(pathToFileURL(resolve(root, script)).href) as { apply(ctx: Context): void; name?: string; inject?: string[] }
  const fiber = ctx.plugin(plugin)
  await fiber
  try {
    const registered = ctx.tools.schemas().map(tool => tool.name).sort()
    const promptCatalog = (await ctx.systemPrompt.assemble()).tools.map(tool => tool.name).sort()
    const allowed = await callTool(ctx, 'drill-call-allow', 'drill_echo', { text: 'one' })
    if (allowed.isError) throw new Error('allowed drill call failed: ' + resultText(allowed))
    if (typeof allowed.value !== 'string') throw new Error('drill_echo returned a non-string value')
    const denied = await callTool(ctx, 'drill-call-deny', 'drill_echo', { text: 'deny' })
    return {
      providerScript: script,
      registered,
      catalog: ctx.tools.schemas().map(tool => tool.name).sort(),
      promptCatalog,
      echoResponse: allowed.value,
      permissionDenied: denied.isError,
      permissionMessage: denied.isError ? denied.error.message : 'not denied',
    }
  } finally {
    await fiber.dispose()
  }
}

/**
 * Mount alpha then beta tool-provider plugins against one unchanged registry and
 * exercise catalog, execution, and the pre-execute permission path.
 * @param root - repository root.
 * @returns observed provider sides plus kernel source hashes.
 */
export async function runToolProviderDrill(root: string): Promise<ToolProviderDrill> {
  const before = await sourceHash(root, TOOL_KERNEL_SOURCE)
  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name === 'drill_echo' && JSON.stringify(exec.arguments).includes('deny')) {
        return { kind: 'deny' as const, reason: 'drill permission denied' }
      }
      return next()
    })
    const alpha = await observeToolProvider(ctx, root, TOOL_PROVIDER_SCRIPTS[0])
    const beta = await observeToolProvider(ctx, root, TOOL_PROVIDER_SCRIPTS[1])
    return {
      changedConfigurationField: 'tool-provider plugin',
      sides: [alpha, beta],
      kernelSource: TOOL_KERNEL_SOURCE,
      kernelSourceSha256Before: before,
      kernelSourceSha256After: await sourceHash(root, TOOL_KERNEL_SOURCE),
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

/** One sandbox-provider side observed through the unchanged PowerShell consumer. */
export interface SandboxProviderSide {
  /** Provider implementation or configuration used for this side. */
  provider: string
  /** Marker emitted by the confined child proving the wrapper ran. */
  response: string
  /** Consumer-reported child exit code. */
  exitCode: number
  /** Policy mode the consumer stamped on the result. */
  mode: string
  /** Enforcement the provider declared and the consumer reported. */
  enforcement: string
  /** Whether the consumer classified the run as a denial. */
  denied: boolean
}

/** Evidence that sandbox providers swap without consumer or kernel changes. */
export interface SandboxProviderDrill {
  changedConfigurationField: 'sandbox provider plugin'
  sides: [SandboxProviderSide, SandboxProviderSide]
  consumerSource: string
  consumerSourceSha256Before: string
  consumerSourceSha256After: string
  kernelSource: string
  kernelSourceSha256Before: string
  kernelSourceSha256After: string
}

async function runSandboxSide(root: string, dirs: { project: string; spill: string }, provider: 'local' | 'beta'): Promise<SandboxProviderSide> {
  const ctx = new Context()
  try {
    await ctx.plugin(SessionProjectionRegistry)
    if (provider === 'local') {
      await ctx.plugin(LocalSandboxProvider, {
        runnerCommand: [process.execPath, resolve(root, SANDBOX_RUNNER), 'alpha'],
        runnerFailureSignatures: ['drill-sandbox-runner:'],
      })
    } else {
      const plugin = await import(pathToFileURL(resolve(root, SANDBOX_BETA)).href) as { default: new (ctx: Context) => SandboxProvider }
      await ctx.plugin(plugin.default)
    }
    await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: dirs.project })
    await ctx.plugin(LocalSubprocessRuntime)
    if (ctx.subprocess instanceof LocalSubprocessRuntime) ctx.subprocess.internals = { spillDir: dirs.spill }
    await ctx.plugin(SandboxPwshExecutor, { graceMs: 200 })
    const spec = ctx.shell.resolve({
      command: "Write-Output ('sandbox:' + $env:DRILL_SANDBOX_PROVIDER)",
      workdir: dirs.project,
      sandboxPolicy: { mode: 'workspace-write', workspaceRoot: dirs.project },
    })
    const result = await (await ctx.shell.execute(spec)).result()
    return {
      provider: provider === 'local' ? 'LocalSandboxProvider(runnerCommand)' : SANDBOX_BETA,
      response: result.stdout.text.trim(),
      exitCode: result.exitCode ?? -1,
      mode: result.sandbox?.mode ?? 'missing',
      enforcement: result.sandbox?.enforcement ?? 'missing',
      denied: result.sandbox?.denied ?? false,
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

/**
 * Swap the real LocalSandboxProvider for a second SandboxProvider implementation
 * under the same SandboxPwshExecutor consumer and compare stamped facts.
 * @param root - repository root.
 * @returns both observed sides plus kernel and consumer source hashes.
 */
export async function runSandboxProviderDrill(root: string): Promise<SandboxProviderDrill> {
  const kernelBefore = await sourceHash(root, SANDBOX_KERNEL_SOURCE)
  const consumerBefore = await sourceHash(root, SANDBOX_CONSUMER_SOURCE)
  const temp = await mkdtemp(join(tmpdir(), 'pcs-x001-sandbox-'))
  try {
    const dirs = { project: join(temp, 'project'), spill: join(temp, 'spill') }
    await mkdir(dirs.project, { recursive: true })
    await mkdir(dirs.spill, { recursive: true })
    const project = await realpath(dirs.project)
    const sides: [SandboxProviderSide, SandboxProviderSide] = [
      await runSandboxSide(root, { project, spill: dirs.spill }, 'local'),
      await runSandboxSide(root, { project, spill: dirs.spill }, 'beta'),
    ]
    return {
      changedConfigurationField: 'sandbox provider plugin',
      sides,
      consumerSource: SANDBOX_CONSUMER_SOURCE,
      consumerSourceSha256Before: consumerBefore,
      consumerSourceSha256After: await sourceHash(root, SANDBOX_CONSUMER_SOURCE),
      kernelSource: SANDBOX_KERNEL_SOURCE,
      kernelSourceSha256Before: kernelBefore,
      kernelSourceSha256After: await sourceHash(root, SANDBOX_KERNEL_SOURCE),
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

interface MemoryHost {
  ctx: Context
  project: WorkspaceId
  session: SessionId
}

async function createDir(parent: string, name: string): Promise<string> {
  const dir = join(parent, name)
  await mkdir(dir, { recursive: true })
  return realpath(dir)
}

async function bootMemoryHost(backend: 'json' | 'sqlite', storage: string, workDir: string, config: MemoryConfig): Promise<MemoryHost> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    if (backend === 'json') await ctx.plugin(JsonStorage, { root: storage })
    else await ctx.plugin(Sqlite, { path: storage })
    await ctx.plugin(Domain, { backend })
    ctx.provide('sessionPersistence', { list: () => Promise.resolve([]) } as never)
    await ctx.plugin(WorkspaceRegistry)
    const workspace = await ctx.workspaceRegistry.create(workDir)
    const session = await ctx.workspaceRegistry.projects.reserve(workspace.id)
    await ctx.plugin(Memory, config)
    return { ctx, project: workspace.id, session }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

function recallAt8(memory: Context['memory'], project: WorkspaceId, idsBySummary: ReadonlyMap<string, string>): { recall: number; matched: number; expected: number } {
  let matched = 0
  let expected = 0
  for (const entry of RECALL_FACTS) {
    const [query, summaries] = entry.case
    const ids = new Set(memory.recall(project, query).slice(0, 8).map(hit => String(hit.id)))
    for (const summary of summaries) {
      expected++
      const id = idsBySummary.get(summary)
      if (id !== undefined && ids.has(id)) matched++
    }
  }
  return { recall: expected === 0 ? 0 : matched / expected, matched, expected }
}

/** Evidence for replacing the memory storage backend without changing MemoryService. */
export interface MemoryBackendDrill {
  backends: ['json', 'sqlite']
  factsSeeded: number
  jsonRecallAt8: number
  sqliteRecallAt8: number
  recallDropPercentagePoints: number
  exportedFacts: number
  rebuiltFacts: number
  pinnedRoundTrip: boolean
  defaultInjectionOff: boolean
  memoryServiceSource: string
  memoryServiceSha256Before: string
  memoryServiceSha256After: string
}

/**
 * Seed one fact set on the JSON backend, export it, rebuild it on SQLite, and
 * compare Recall@8. Also verifies default auto-injection stays off.
 * @param root - repository root.
 * @returns measured recall, export counts and unchanged-service hashes.
 */
export async function runMemoryBackendDrill(root: string): Promise<MemoryBackendDrill> {
  const before = await sourceHash(root, MEMORY_SERVICE_SOURCE)
  const temp = await mkdtemp(join(tmpdir(), 'pcs-x001-memory-'))
  try {
    const defaultHost = await bootMemoryHost('json', join(temp, 'json-default'), await createDir(temp, 'work-default'), { enabled: true })
    const sentinel = await defaultHost.ctx.memory.remember(defaultHost.project, {
      session: defaultHost.session, seq: 1, summary: 'default injection sentinel',
      quote: 'Please remember default injection sentinel', kind: 'preference',
    })
    const defaultInjectionOff = !defaultHost.ctx.memory.injectionEnabled
      && defaultHost.ctx.memory.context(defaultHost.project, 'default injection sentinel', 8192) === ''
    await defaultHost.ctx.memory.forget(defaultHost.project, defaultHost.session, sentinel.id)
    await defaultHost.ctx.fiber.dispose()

    const jsonHost = await bootMemoryHost('json', join(temp, 'json-store'), await createDir(temp, 'work-json'), {
      enabled: true, inject: true, maxHits: 8, maxContextBytes: 2048,
    })
    const jsonIds = new Map<string, string>()
    let pinnedId: MemoryId | undefined
    let pinnedSummary = ''
    let seq = 100
    for (const entry of RECALL_FACTS) {
      const hit = await jsonHost.ctx.memory.remember(jsonHost.project, {
        session: jsonHost.session, seq: seq++, summary: entry.summary,
        quote: 'Please remember ' + entry.summary, kind: entry.kind,
      })
      jsonIds.set(entry.summary, String(hit.id))
      if (pinnedSummary === '' && entry.summary === 'timestamps standardize on UTC') {
        pinnedSummary = entry.summary
        pinnedId = hit.id
      }
    }
    if (pinnedId === undefined) throw new Error('drill fixture did not seed the pinned fact')
    await jsonHost.ctx.memory.pin(jsonHost.project, jsonHost.session, pinnedId, true)
    const jsonRecall = recallAt8(jsonHost.ctx.memory, jsonHost.project, jsonIds)
    const exported = jsonHost.ctx.memory.exportFacts(jsonHost.project, jsonHost.session)
    await jsonHost.ctx.fiber.dispose()

    const sqliteHost = await bootMemoryHost('sqlite', join(temp, 'sqlite-store.sqlite'), await createDir(temp, 'work-sqlite'), {
      enabled: true, inject: true, maxHits: 8, maxContextBytes: 2048,
    })
    try {
      const sqliteIds = new Map<string, string>()
      for (const fact of exported) {
        const hit = await sqliteHost.ctx.memory.remember(sqliteHost.project, {
          session: sqliteHost.session, seq: fact.evidence.seq, summary: fact.summary,
          quote: fact.evidence.quote, kind: fact.kind,
        })
        await sqliteHost.ctx.memory.pin(sqliteHost.project, sqliteHost.session, hit.id, fact.pinned)
        sqliteIds.set(fact.summary, String(hit.id))
      }
      const sqliteRecall = recallAt8(sqliteHost.ctx.memory, sqliteHost.project, sqliteIds)
      const rebuilt = sqliteHost.ctx.memory.exportFacts(sqliteHost.project, sqliteHost.session)
      const pinnedRoundTrip = exported.some(fact => fact.summary === pinnedSummary && fact.pinned)
        && rebuilt.some(fact => fact.summary === pinnedSummary && fact.pinned)
      return {
        backends: ['json', 'sqlite'],
        factsSeeded: RECALL_FACTS.length,
        jsonRecallAt8: jsonRecall.recall,
        sqliteRecallAt8: sqliteRecall.recall,
        recallDropPercentagePoints: Number(((jsonRecall.recall - sqliteRecall.recall) * 100).toFixed(2)),
        exportedFacts: exported.length,
        rebuiltFacts: rebuilt.length,
        pinnedRoundTrip,
        defaultInjectionOff,
        memoryServiceSource: MEMORY_SERVICE_SOURCE,
        memoryServiceSha256Before: before,
        memoryServiceSha256After: await sourceHash(root, MEMORY_SERVICE_SOURCE),
      }
    } finally {
      await sqliteHost.ctx.fiber.dispose()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

/** Result of checking project export-format acceptance and explicit refusal. */
export interface ExportCompatibilityDrill {
  currentArchiveVersion: number
  currentMetadataArchiveAccepted: boolean
  legacyMetadataArchiveAccepted: boolean
  historyFormat: string
  historyVersion: number
  historyV1Accepted: boolean
  importedHistoryAudit: number
  unsupportedVersionRejected: boolean
  unsupportedVersionError: { name: string; code: string; reason: string; message: string }
  legacyFormatRejected: boolean
  rejectedImportLeftDestinationEmpty: boolean
}

const HISTORY_LIMITS = { maxBytes: 1_000_000, maxTextBytes: 1_000_000 } as const

function projectCommandRefusal(error: unknown): { name: string; code: string; reason: string; message: string } {
  if (error instanceof ProjectCommandError) {
    return { name: error.name, code: error.code, reason: error.reason, message: error.message }
  }
  if (error instanceof Error) return { name: error.name, code: 'NO_CODE', reason: 'NO_REASON', message: error.message }
  return { name: typeof error, code: 'NO_CODE', reason: 'NO_REASON', message: String(error) }
}

/**
 * Accept current and legacy v1 project metadata/history exports and prove that
 * unsupported format versions and legacy format names are explicitly refused
 * without leaving a half-imported destination.
 * @param root - repository root.
 * @returns accepted formats, observed refusal details and destination state.
 */
export async function runExportCompatibilityDrill(): Promise<ExportCompatibilityDrill> {
  const temp = await mkdtemp(join(tmpdir(), 'pcs-x001-export-'))
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: join(temp, 'storage') })
    await ctx.plugin(Domain, { backend: 'json' })
    ctx.provide('sessionPersistence', { list: () => Promise.resolve([]) } as never)
    await ctx.plugin(WorkspaceRegistry)
    const projects = ctx.workspaceRegistry.projects
    const sourceWs = await ctx.workspaceRegistry.create(await createDir(temp, 'source'))
    await projects.reserve(sourceWs.id)
    const archive = projects.exportProject(sourceWs.id)
    if (archive === undefined) throw new Error('exportProject returned no archive for the drill project')
    const archiveCopy = await ctx.workspaceRegistry.create(await createDir(temp, 'archive-copy'))
    const imported = await projects.importProject(archiveCopy.id, archive)
    const currentMetadataArchiveAccepted = imported.sessionId !== archive.sessionId

    const legacyArchive = {
      version: 1,
      projectId: 'legacy-project-0001',
      sessionId: 'legacy-session-0001',
      createdAt: 1_700_000_000_000,
      brief: { name: 'Legacy archive', constraints: [] },
    }
    const legacyCopy = await ctx.workspaceRegistry.create(await createDir(temp, 'legacy-copy'))
    const legacyImported = await projects.importProject(legacyCopy.id, legacyArchive)
    const legacyMetadataArchiveAccepted = legacyImported.plans.length === 0 && legacyImported.tasks.length === 0

    const historyText = await projects.exportHistory(sourceWs.id, {
      ...HISTORY_LIMITS,
      facts: () => [],
      readVersion: () => Promise.resolve(undefined),
    })
    const decoded = decodeHistory(historyText, HISTORY_LIMITS)
    const historyCopy = await ctx.workspaceRegistry.create(await createDir(temp, 'history-copy'))
    await projects.importHistory(historyCopy.id, historyText, HISTORY_LIMITS)
    const importedRecord = projects.readProject(historyCopy.id)
    const importedHistoryAudit = importedRecord?.audit.filter(row => row.action === 'history.imported').length ?? -1
    const historyV1Accepted = importedHistoryAudit === 1

    const envelope = JSON.parse(historyText) as { format: string; version: number; sha256: string; payload: unknown }
    const digestOf = (payload: unknown) => sha256(JSON.stringify(payload))
    const rejectedCopy = await ctx.workspaceRegistry.create(await createDir(temp, 'rejected-copy'))
    let unsupported: ReturnType<typeof projectCommandRefusal> = { name: 'none', code: 'none', reason: 'none', message: 'none' }
    let unsupportedVersionRejected = false
    try {
      const versionTwo = JSON.stringify({ ...envelope, version: 2, sha256: digestOf(envelope.payload) })
      await projects.importHistory(rejectedCopy.id, versionTwo, HISTORY_LIMITS)
    } catch (error) {
      unsupported = projectCommandRefusal(error)
      unsupportedVersionRejected = unsupported.reason === 'invalid-history'
    }
    const unsupportedImportEmpty = projects.readProject(rejectedCopy.id) === undefined
    let legacyFormatRejected = false
    try {
      decodeHistory(JSON.stringify({ ...envelope, format: 'pcs.project-history-v0', sha256: digestOf(envelope.payload) }), HISTORY_LIMITS)
    } catch (error) {
      legacyFormatRejected = projectCommandRefusal(error).reason === 'invalid-history'
    }
    return {
      currentArchiveVersion: archive.version,
      currentMetadataArchiveAccepted,
      legacyMetadataArchiveAccepted,
      historyFormat: decoded.format,
      historyVersion: decoded.version,
      historyV1Accepted,
      importedHistoryAudit,
      unsupportedVersionRejected,
      unsupportedVersionError: unsupported,
      legacyFormatRejected,
      rejectedImportLeftDestinationEmpty: unsupportedImportEmpty,
    }
  } finally {
    await ctx.fiber.dispose()
    await rm(temp, { recursive: true, force: true })
  }
}
