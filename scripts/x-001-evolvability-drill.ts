/**
 * Reproducible X-001 evolvability drill: replace model, tool, sandbox and memory
 * providers through their public seams, upgrade/roll back legacy project and
 * memory data, and check export compatibility. Runs offline against temporary
 * storage and writes a deterministic JSON report.
 */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { type LlmAdapter, type StreamChunk } from '@deepseek-ai/dsh-llm'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as Domain from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry, { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import Memory from '@deepseek-ai/dsh-memory'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import {
  runExportCompatibilityDrill, runMemoryBackendDrill, runSandboxProviderDrill, runToolProviderDrill,
  type ExportCompatibilityDrill, type MemoryBackendDrill, type SandboxProviderDrill, type ToolProviderDrill,
} from './x-001-seam-drills.ts'

/** Fixed legacy identities used by the upgrade and rollback drill. */
export const LEGACY_FIXTURE = {
  workspaceId: 'legacy-workspace-0001',
  sessionId: 'session-legacy-0001',
  factId: '00000000-0000-4000-8000-000000000001',
  evidenceId: '00000000-0000-4000-8000-000000000002',
  createdAt: 1_700_000_000_000,
  summary: 'Launch target is Friday',
  quote: 'Please remember the launch target is Friday',
} as const

/** One model-provider side of the replacement drill. */
export interface ProviderDrillSide {
  /** Repository-relative provider script path selected by configuration. */
  script: string
  /** Provider route registered with the unchanged LlmRuntime. */
  provider: string
  /** Model identifier passed to the adapter. */
  model: string
  /** Collected text response emitted by the scripted adapter. */
  response: string
  /** Ordered stream chunk types proving the normal stream contract ran. */
  chunkTypes: string[]
}

/** Structured X-001 drill report written to disk for review and CI. */
export interface DrillReport {
  drill: 'X-001'
  generatedAt: string
  ok: boolean
  checks: Record<string, boolean>
  modelProviderReplacement: {
    changedConfigurationField: 'modelProvider.script'
    sides: [ProviderDrillSide, ProviderDrillSide]
    kernelSource: string
    kernelSourceSha256Before: string
    kernelSourceSha256After: string
  }
  dataUpgrade: {
    workspaceId: string
    sessionId: string
    projectRecordFormat: string
    memoryRecord: { factId: string; evidenceId: string; summary: string }
    legacyReadback: { workspace: boolean; project: boolean; memory: boolean }
    upgradedReadback: { projectAudit: number; memoryFacts: number; persistedFiles: boolean }
    rollback: { restoredProjectAudit: number; restoredMemoryFacts: number; workspaceRestored: boolean }
    backupFiles: string[]
  }
  toolProviderReplacement: ToolProviderDrill
  sandboxProviderReplacement: SandboxProviderDrill
  memoryBackendReplacement: MemoryBackendDrill
  exportCompatibility: ExportCompatibilityDrill
  uncoveredSeams: string[]
}

/** Options for one drill run. */
export interface DrillOptions {
  /** Repository root containing packages and scripts. Defaults to this script's parent. */
  root?: string
  /** Report destination path. Defaults to scripts/evidence/x-001-report.json. */
  out?: string
  /** Fixed generation timestamp for deterministic reports. Defaults to now. */
  at?: string
  /** Suppress stdout summary when true. */
  quiet?: boolean
}

const PROVIDER_ROUTE = 'drill-provider'
const PROVIDER_MODEL = 'drill-model'
const MODEL_SCRIPT_FIELD = 'modelProvider.script'
const KERNEL_SOURCE = 'packages/llm/llm/src/index.ts'
const PROVIDER_SCRIPTS = ['scripts/drill/providers/alpha.ts', 'scripts/drill/providers/beta.ts'] as const

const UNCOVERED_SEAMS = [
  'coordination-strategy registration drill: no strategy-provider or mode-registry seam exists in the product yet',
  'new MCP server registration drill: tool-provider swap is covered, but no offline MCP client/transport fixture is wired into this drill',
  'remote-control pairing and audit drill: no authenticated pairing host service is available as a product seam yet',
  'recorded-session replay and pass^k A/B comparison: the snapshot harness is a separate vitest configuration; no repeatable pass^k A/B runner exists and deterministic replay would not be real pass^k evidence',
  'live migration of a released on-disk generation with schema-version bump: legacy v1 readback is covered, but no released generation/schema bump is declared to migrate',
] as const

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function collectText(chunks: readonly StreamChunk[]): string {
  return chunks
    .filter((chunk): chunk is Extract<StreamChunk, { type: 'text-delta' }> => chunk.type === 'text-delta')
    .map(chunk => chunk.text)
    .join('')
}

async function runProviderSide(root: string, script: string): Promise<ProviderDrillSide> {
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    const loaded = await import(pathToFileURL(resolve(root, script)).href) as { default: new () => LlmAdapter }
    ctx.llm.registerAdapter([PROVIDER_ROUTE], new loaded.default())
    const chunks: StreamChunk[] = []
    for await (const chunk of ctx.llm.stream({ provider: PROVIDER_ROUTE, model: PROVIDER_MODEL, messages: [] })) chunks.push(chunk)
    return {
      script,
      provider: PROVIDER_ROUTE,
      model: PROVIDER_MODEL,
      response: collectText(chunks),
      chunkTypes: chunks.map(chunk => chunk.type),
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

async function runModelProviderDrill(root: string): Promise<DrillReport['modelProviderReplacement']> {
  const before = await readFile(resolve(root, KERNEL_SOURCE), 'utf8')
  const sides: [ProviderDrillSide, ProviderDrillSide] = [
    await runProviderSide(root, PROVIDER_SCRIPTS[0]),
    await runProviderSide(root, PROVIDER_SCRIPTS[1]),
  ]
  const after = await readFile(resolve(root, KERNEL_SOURCE), 'utf8')
  return {
    changedConfigurationField: MODEL_SCRIPT_FIELD,
    sides,
    kernelSource: KERNEL_SOURCE,
    kernelSourceSha256Before: sha256(before),
    kernelSourceSha256After: sha256(after),
  }
}

function seedLegacyData(): { workspace: unknown; project: unknown; memory: unknown } {
  const { workspaceId, sessionId, factId, evidenceId, createdAt, summary, quote } = LEGACY_FIXTURE
  const workspace = {
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds: [workspaceId] },
    tables: {
      workspaces: {
        [workspaceId]: {
          path: '<legacy-path>',
          title: 'Legacy project',
          sessionIds: [sessionId],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
      },
    },
  }
  // A bare top-level v1 project record written before the local wrapper and
  // operation ledger existed; the current reader accepts both layouts.
  const project = {
    unit: { name: 'project', version: 1 },
    global: null,
    tables: {
      projects: {
        [workspaceId]: {
          sessionId, createdAt,
          plans: [], decisions: [], goals: [], tasks: [], runs: [], artifacts: [], reviews: [], audit: [],
        },
      },
      deletions: {},
    },
  }
  // A fact carrying only the original required fields; later optional fields
  // (stability, confidence, usage counters) must default on read and upgrade.
  const memory = {
    unit: { name: 'memory', version: 1 },
    global: null,
    tables: {
      facts: {
        [factId]: {
          id: factId, project: workspaceId, at: createdAt, state: 'active',
          summary, kind: 'fact', source: 'user_explicit', pinned: false,
          evidence: { evidence_id: evidenceId, session: sessionId, seq: 1, quote },
        },
      },
      reviews: {},
      suggestions: {},
      shares: {},
    },
  }
  return { workspace, project, memory }
}

async function bootStorageStack(root: string, sessionCwd: string): Promise<Context> {
  const ctx = new Context()
  try {
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root })
    await ctx.plugin(Domain, { backend: 'json' })
    const { sessionId, createdAt } = LEGACY_FIXTURE
    ctx.provide('sessionPersistence', {
      list: () => Promise.resolve([{
        header: {
          version: SESSION_FORMAT_VERSION, id: SessionId(sessionId), createdAt,
          isSeeded: false, cwd: sessionCwd,
        },
        revision: 'legacy-revision-1',
      }]),
      open: () => { throw new Error('drill does not open session logs') },
      stat: () => { throw new Error('drill does not stat session logs') },
    } as never)
    await ctx.plugin(WorkspaceRegistry)
    await ctx.plugin(Memory, { enabled: true })
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

interface LegacyReadback {
  workspace: boolean
  project: boolean
  memory: boolean
}

function readLegacy(ctx: Context): { readback: LegacyReadback; audit: number; facts: number } {
  const { workspaceId, sessionId, summary } = LEGACY_FIXTURE
  const workspace = ctx.workspaceRegistry.get(WorkspaceId(workspaceId))
  const project = ctx.workspaceRegistry.projects.readProject(WorkspaceId(workspaceId))
  const page = ctx.memory.inspect(WorkspaceId(workspaceId), SessionId(sessionId), 0)
  return {
    readback: {
      workspace: workspace !== undefined && workspace.title === 'Legacy project'
        && workspace.sessionIds.length === 1 && String(workspace.sessionIds[0]) === sessionId,
      project: project !== undefined && String(project.sessionId) === sessionId && project.audit.length === 0,
      memory: page.total === 1 && page.page[0] !== undefined
        && !('hidden' in page.page[0] && page.page[0].hidden) && page.page[0].summary === summary,
    },
    audit: project?.audit.length ?? -1,
    facts: page.total,
  }
}

async function runDataUpgradeDrill(): Promise<DrillReport['dataUpgrade']> {
  const { workspaceId, sessionId, factId, evidenceId, summary } = LEGACY_FIXTURE
  const temp = await mkdtemp(join(tmpdir(), 'pcs-x001-drill-'))
  const storageRoot = join(temp, 'storages')
  const backupRoot = join(temp, 'backup')
  const projectDir = join(temp, 'project')
  const files = ['workspace.json', 'project.json', 'memory.json']
  try {
    await mkdir(storageRoot, { recursive: true })
    await mkdir(backupRoot, { recursive: true })
    await mkdir(projectDir, { recursive: true })
    const projectPath = await realpath(projectDir)
    const seeded = seedLegacyData()
    // Replace the placeholder path with the real temporary directory for the
    // workspace record before serializing; the report never prints this path.
    const workspaceDocument = seeded.workspace as {
      tables: { workspaces: Record<string, { path: string }> }
      [key: string]: unknown
    }
    const workspaceRecord = workspaceDocument.tables.workspaces[workspaceId]
    if (workspaceRecord === undefined) throw new Error('drill fixture is missing its workspace record')
    workspaceRecord.path = projectPath
    await writeFile(join(storageRoot, 'workspace.json'), JSON.stringify(seeded.workspace, null, 2) + '\n')
    await writeFile(join(storageRoot, 'project.json'), JSON.stringify(seeded.project, null, 2) + '\n')
    await writeFile(join(storageRoot, 'memory.json'), JSON.stringify(seeded.memory, null, 2) + '\n')
    for (const file of files) await copyFile(join(storageRoot, file), join(backupRoot, file))

    let legacy: ReturnType<typeof readLegacy>
    let upgradedAudit = 0
    let upgradedFacts = 0
    let persistedFiles = false
    const legacyCtx = await bootStorageStack(storageRoot, projectPath)
    try {
      legacy = readLegacy(legacyCtx)
      await legacyCtx.workspaceRegistry.projects.recordDenial(WorkspaceId(workspaceId), {
        commandId: 'drill-command-1', correlationId: 'drill-correlation-1', actor: 'host', sessionId: SessionId(sessionId),
      }, 'tool/pwsh', 'denied')
      await legacyCtx.memory.remember(WorkspaceId(workspaceId), {
        session: SessionId(sessionId), seq: 2, summary: 'Migrated project fact',
        quote: 'Please remember the migrated project fact', kind: 'fact',
      })
      const upgradedProject = legacyCtx.workspaceRegistry.projects.readProject(WorkspaceId(workspaceId))
      upgradedAudit = upgradedProject?.audit.length ?? -1
      upgradedFacts = legacyCtx.memory.inspect(WorkspaceId(workspaceId), SessionId(sessionId), 0).total
    } finally {
      await legacyCtx.fiber.dispose()
    }
    const projectDocument = JSON.parse(await readFile(join(storageRoot, 'project.json'), 'utf8')) as {
      tables: { projects: Record<string, { audit: string[] }> }
    }
    const memoryDocument = JSON.parse(await readFile(join(storageRoot, 'memory.json'), 'utf8')) as {
      tables: { facts: Record<string, unknown> }
    }
    persistedFiles = (projectDocument.tables.projects[workspaceId]?.audit.length ?? 0) > 0
      && Object.keys(memoryDocument.tables.facts).length === 2

    for (const file of files) await copyFile(join(backupRoot, file), join(storageRoot, file))
    const rolledCtx = await bootStorageStack(storageRoot, projectPath)
    let restored: ReturnType<typeof readLegacy>
    try {
      restored = readLegacy(rolledCtx)
    } finally {
      await rolledCtx.fiber.dispose()
    }
    return {
      workspaceId,
      sessionId,
      projectRecordFormat: 'bare-v1-record-without-operations',
      memoryRecord: { factId, evidenceId, summary },
      legacyReadback: legacy.readback,
      upgradedReadback: { projectAudit: upgradedAudit, memoryFacts: upgradedFacts, persistedFiles },
      rollback: {
        restoredProjectAudit: restored.audit,
        restoredMemoryFacts: restored.facts,
        workspaceRestored: restored.readback.workspace && restored.readback.project,
      },
      backupFiles: files,
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

/**
 * Run both offline drills and write the JSON report.
 * @param options - repository root, report destination, fixed timestamp, and output mode.
 * @returns the validated report also written to the destination path.
 */
export async function runEvolvabilityDrill(options: DrillOptions = {}): Promise<DrillReport> {
  const root = options.root ?? resolve(import.meta.dirname, '..')
  const out = options.out ?? join(root, 'scripts/evidence/x-001-report.json')
  const generatedAt = options.at ?? new Date().toISOString()
  const modelProviderReplacement = await runModelProviderDrill(root)
  const dataUpgrade = await runDataUpgradeDrill()
  const toolProviderReplacement = await runToolProviderDrill(root)
  const sandboxProviderReplacement = await runSandboxProviderDrill(root)
  const memoryBackendReplacement = await runMemoryBackendDrill(root)
  const exportCompatibility = await runExportCompatibilityDrill()
  const [alpha, beta] = modelProviderReplacement.sides
  const [toolAlpha, toolBeta] = toolProviderReplacement.sides
  const [sandboxAlpha, sandboxBeta] = sandboxProviderReplacement.sides
  const checks: Record<string, boolean> = {
    providerScriptChangedByConfiguration: alpha.script !== beta.script && alpha.provider === beta.provider && alpha.model === beta.model,
    providerAlphaAnswered: alpha.response === 'alpha-script-response' && alpha.chunkTypes.at(-1) === 'finish',
    providerBetaAnswered: beta.response === 'beta-script-response' && beta.chunkTypes.at(-1) === 'finish',
    kernelSourceUnchanged: modelProviderReplacement.kernelSourceSha256Before === modelProviderReplacement.kernelSourceSha256After,
    legacyWorkspaceRead: dataUpgrade.legacyReadback.workspace,
    legacyProjectRead: dataUpgrade.legacyReadback.project,
    legacyMemoryRead: dataUpgrade.legacyReadback.memory,
    upgradedProjectAuditWritten: dataUpgrade.upgradedReadback.projectAudit === 1,
    upgradedMemoryFactWritten: dataUpgrade.upgradedReadback.memoryFacts === 2 && dataUpgrade.upgradedReadback.persistedFiles,
    rollbackRestoredProjectAudit: dataUpgrade.rollback.restoredProjectAudit === 0,
    rollbackRestoredMemoryFacts: dataUpgrade.rollback.restoredMemoryFacts === 1,
    rollbackRestoredWorkspace: dataUpgrade.rollback.workspaceRestored,
    toolProvidersSwitchedWithoutKernelChange: toolAlpha.providerScript !== toolBeta.providerScript
      && toolAlpha.echoResponse === 'alpha:one' && toolBeta.echoResponse === 'beta:one'
      && toolAlpha.permissionDenied && toolBeta.permissionDenied
      && toolProviderReplacement.kernelSourceSha256Before === toolProviderReplacement.kernelSourceSha256After,
    toolCatalogsMatchRegistration: toolAlpha.catalog.join(',') === 'drill_alpha_only,drill_echo'
      && toolAlpha.promptCatalog.join(',') === 'drill_alpha_only,drill_echo'
      && toolBeta.catalog.join(',') === 'drill_beta_only,drill_echo'
      && toolBeta.promptCatalog.join(',') === 'drill_beta_only,drill_echo',
    sandboxProvidersSwitchedWithoutConsumerChange: sandboxAlpha.provider !== sandboxBeta.provider
      && sandboxAlpha.response === 'sandbox:alpha' && sandboxBeta.response === 'sandbox:beta'
      && sandboxAlpha.exitCode === 0 && sandboxBeta.exitCode === 0
      && sandboxAlpha.mode === 'workspace-write' && sandboxBeta.mode === 'workspace-write'
      && sandboxAlpha.enforcement === 'full' && sandboxBeta.enforcement === 'partial'
      && sandboxProviderReplacement.kernelSourceSha256Before === sandboxProviderReplacement.kernelSourceSha256After
      && sandboxProviderReplacement.consumerSourceSha256Before === sandboxProviderReplacement.consumerSourceSha256After,
    memoryBackendDropWithin5pp: Math.abs(memoryBackendReplacement.recallDropPercentagePoints) <= 5
      && memoryBackendReplacement.jsonRecallAt8 >= 0.8 && memoryBackendReplacement.sqliteRecallAt8 >= 0.8,
    memoryBackendExportRebuilt: memoryBackendReplacement.exportedFacts === memoryBackendReplacement.factsSeeded
      && memoryBackendReplacement.rebuiltFacts === memoryBackendReplacement.factsSeeded
      && memoryBackendReplacement.pinnedRoundTrip,
    memoryDefaultInjectionOff: memoryBackendReplacement.defaultInjectionOff,
    memoryServiceSourceUnchanged: memoryBackendReplacement.memoryServiceSha256Before === memoryBackendReplacement.memoryServiceSha256After,
    exportArchiveAccepted: exportCompatibility.currentMetadataArchiveAccepted
      && exportCompatibility.legacyMetadataArchiveAccepted && exportCompatibility.historyV1Accepted,
    exportUnsupportedVersionRefused: exportCompatibility.unsupportedVersionRejected
      && exportCompatibility.legacyFormatRejected
      && exportCompatibility.rejectedImportLeftDestinationEmpty
      && exportCompatibility.unsupportedVersionError.reason === 'invalid-history',
  }
  const report: DrillReport = {
    drill: 'X-001',
    generatedAt,
    ok: Object.values(checks).every(Boolean),
    checks,
    modelProviderReplacement,
    dataUpgrade,
    toolProviderReplacement,
    sandboxProviderReplacement,
    memoryBackendReplacement,
    exportCompatibility,
    uncoveredSeams: [...UNCOVERED_SEAMS],
  }
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, JSON.stringify(report, null, 2) + '\n')
  if (options.quiet !== true) {
    process.stdout.write('X-001 evolvability drill ' + (report.ok ? 'passed' : 'FAILED') + '\n')
    process.stdout.write('model provider: ' + alpha.response + ' -> ' + beta.response + '\n')
    process.stdout.write('data upgrade: ' + JSON.stringify(dataUpgrade.legacyReadback)
      + ' rollback=' + JSON.stringify(dataUpgrade.rollback) + '\n')
    process.stdout.write('tool provider: ' + toolAlpha.echoResponse + ' -> ' + toolBeta.echoResponse + '\n')
    process.stdout.write('sandbox provider: ' + sandboxAlpha.response + ' -> ' + sandboxBeta.response + '\n')
    process.stdout.write('memory backend recall@8: ' + memoryBackendReplacement.jsonRecallAt8.toFixed(4)
      + ' -> ' + memoryBackendReplacement.sqliteRecallAt8.toFixed(4)
      + ' drop=' + String(memoryBackendReplacement.recallDropPercentagePoints) + 'pp\n')
    process.stdout.write('export compatibility: metadata=' + String(exportCompatibility.currentMetadataArchiveAccepted)
      + ' history=' + String(exportCompatibility.historyV1Accepted)
      + ' unsupportedVersionRejected=' + String(exportCompatibility.unsupportedVersionRejected) + '\n')
    process.stdout.write('report: ' + out + '\n')
  }
  if (!report.ok) throw new Error('X-001 evolvability drill failed: ' + Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name).join(', '))
  return report
}

function main(): void {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      at: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: false,
  })
  if (values.help === true) {
    process.stdout.write('Usage: pnpm exec tsx scripts/x-001-evolvability-drill.ts [--out PATH] [--at ISO]\n')
    return
  }
  const options: DrillOptions = {
    ...(values.out === undefined ? {} : { out: values.out }),
    ...(values.at === undefined ? {} : { at: values.at }),
  }
  void runEvolvabilityDrill(options).catch((error: unknown) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
    process.exitCode = 1
  })
}

const entry = process.argv[1]
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url)) main()
