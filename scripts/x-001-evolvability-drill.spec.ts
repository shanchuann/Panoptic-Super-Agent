/** Automated reproducibility check for the X-001 evolvability drill report. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { runEvolvabilityDrill } from './x-001-evolvability-drill.ts'

it('reproduces provider replacement, legacy data upgrade/rollback, memory recall parity and export refusal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pcs-x001-report-'))
  onTestFinished(async () => { await rm(dir, { recursive: true, force: true }) })
  const out = join(dir, 'report.json')
  const report = await runEvolvabilityDrill({
    root: resolve(import.meta.dirname, '..'), out, at: '2026-12-30T00:00:00.000Z', quiet: true,
  })
  expect(report.ok).toBe(true)
  expect(Object.values(report.checks).every(Boolean)).toBe(true)
  const written = JSON.parse(await readFile(out, 'utf8')) as typeof report
  expect(written).toMatchObject({ drill: 'X-001', generatedAt: '2026-12-30T00:00:00.000Z', ok: true })
  expect(written.modelProviderReplacement.sides.map(side => side.response)).toEqual(['alpha-script-response', 'beta-script-response'])
  expect(written.modelProviderReplacement.changedConfigurationField).toBe('modelProvider.script')
  expect(written.dataUpgrade.upgradedReadback).toMatchObject({ projectAudit: 1, memoryFacts: 2, persistedFiles: true })
  expect(written.dataUpgrade.rollback).toMatchObject({ restoredProjectAudit: 0, restoredMemoryFacts: 1, workspaceRestored: true })
  expect(written.toolProviderReplacement.sides.map(side => side.echoResponse)).toEqual(['alpha:one', 'beta:one'])
  expect(written.toolProviderReplacement.sides.map(side => side.permissionDenied)).toEqual([true, true])
  expect(written.toolProviderReplacement.sides[0].catalog).toEqual(['drill_alpha_only', 'drill_echo'])
  expect(written.toolProviderReplacement.sides[1].catalog).toEqual(['drill_beta_only', 'drill_echo'])
  expect(written.toolProviderReplacement.kernelSourceSha256Before).toBe(written.toolProviderReplacement.kernelSourceSha256After)
  expect(written.sandboxProviderReplacement.sides.map(side => side.response)).toEqual(['sandbox:alpha', 'sandbox:beta'])
  expect(written.sandboxProviderReplacement.sides.map(side => side.enforcement)).toEqual(['full', 'partial'])
  expect(written.sandboxProviderReplacement.sides.every(side => side.mode === 'workspace-write' && !side.denied)).toBe(true)
  expect(written.sandboxProviderReplacement.consumerSourceSha256Before).toBe(written.sandboxProviderReplacement.consumerSourceSha256After)
  expect(written.memoryBackendReplacement.jsonRecallAt8).toBeGreaterThanOrEqual(0.8)
  expect(written.memoryBackendReplacement.sqliteRecallAt8).toBeGreaterThanOrEqual(0.8)
  expect(Math.abs(written.memoryBackendReplacement.recallDropPercentagePoints)).toBeLessThanOrEqual(5)
  expect(written.memoryBackendReplacement).toMatchObject({
    factsSeeded: 13, exportedFacts: 13, rebuiltFacts: 13, pinnedRoundTrip: true, defaultInjectionOff: true,
  })
  expect(written.memoryBackendReplacement.memoryServiceSha256Before).toBe(written.memoryBackendReplacement.memoryServiceSha256After)
  expect(written.exportCompatibility).toMatchObject({
    currentArchiveVersion: 1,
    currentMetadataArchiveAccepted: true,
    legacyMetadataArchiveAccepted: true,
    historyFormat: 'pcs.project-history',
    historyVersion: 1,
    historyV1Accepted: true,
    importedHistoryAudit: 1,
    unsupportedVersionRejected: true,
    legacyFormatRejected: true,
    rejectedImportLeftDestinationEmpty: true,
  })
  expect(written.exportCompatibility.unsupportedVersionError).toMatchObject({
    name: 'ProjectCommandError', code: 'PROJECT_COMMAND_REJECTED', reason: 'invalid-history',
  })
  expect(written.uncoveredSeams.length).toBeGreaterThanOrEqual(5)
})
