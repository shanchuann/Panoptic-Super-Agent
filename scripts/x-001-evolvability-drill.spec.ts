/** Automated reproducibility check for the X-001 evolvability drill report. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { runEvolvabilityDrill } from './x-001-evolvability-drill.ts'

it('reproduces provider script replacement and legacy project/memory upgrade and rollback', async () => {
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
  expect(written.uncoveredSeams.length).toBeGreaterThanOrEqual(5)
})
