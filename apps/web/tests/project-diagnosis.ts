/** Exercise the public offline CLI only on data produced by an isolated Web test. */
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from 'vitest'

/**
 * Keep the test workspace out of the home that the standalone command inspects.
 * @param directory - Fresh parent owned by one test.
 * @returns Paths shared by Web startup and the offline command.
 */
export async function diagnosticWorld(directory: string) {
  const home = join(directory, 'home')
  const world = { workspaceCwd: join(directory, 'workspace'), home, storageRoot: join(home, 'storages'), persistenceRoot: join(home, 'sessions') }
  await mkdir(world.workspaceCwd)
  await mkdir(world.persistenceRoot, { recursive: true })
  return world
}

function command(directory: string, home: string, expectedExit: number, ...args: string[]) {
  const pnpm = process.env.npm_execpath
  if (!pnpm || !/pnpm\.(?:c?js|mjs)$/u.test(pnpm)) throw new Error('Run this test with the workspace pnpm script')
  const result = spawnSync(process.execPath, [pnpm, '--silent', 'pcs', '--data', ...args], {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)), windowsHide: true, timeout: 30_000,
    env: { ...process.env, PCS_HOME: home, DSH_HOME: join(directory, 'internal') }, encoding: 'utf8',
  })
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  expect(result.status).toBe(expectedExit)
  expect(result.stderr.trim()).toBe('')
  return JSON.parse(result.stdout) as { status: string; release: string; files: number; sessions: number; bytes: number; digest?: string }
}

async function saveEvidence(name: string, proof: object) {
  const folder = process.env.PCS_REL_EVIDENCE_PATH
  if (!folder) return
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'diagnosis-' + name + '.json'), JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' })
}

/**
 * Check the report, prior and subsequent inventories, and fixed recovery guidance on a closed Web home.
 * @param directory - Private test directory holding the stopped Host.
 * @param name - Unique test case name.
 * @param expected - Exact saved signal counts.
 * @param markers - Fixture strings that must stay outside the report.
 */
export async function diagnoseClosedProject(directory: string, name: string, expected: Record<string, number>, markers: string[]) {
  const home = join(directory, 'home')
  const path = join(directory, name + '.json')
  const original = command(directory, home, 0, 'inspect')
  expect(original.digest).toMatch(/^[0-9a-f]{64}$/u)
  const result = command(directory, home, 0, 'diagnose', path)
  expect(result).toEqual({ status: 'ready', release: original.release, files: original.files, sessions: original.sessions, bytes: original.bytes })
  expect(command(directory, home, 0, 'inspect')).toEqual(original)
  const raw = await readFile(path, 'utf8')
  for (const marker of [directory, original.digest!, ...markers]) expect(raw).not.toContain(marker)
  const report = JSON.parse(raw) as {
    projectHistory: { coverage: string; projects: number; signals: { code: string; count: number; action: string }[] }
  }
  const history = report.projectHistory
  expect(history.projects).toBe(1)
  expect(history.coverage).toMatch(/^(?:per-record|single)$/u)
  const codes = Object.keys(expected).sort()
  expect(history.signals.map(item => item.code)).toEqual(codes)
  for (const item of history.signals) {
    expect(item.action).toMatch(/^[A-Za-z][A-Za-z ,.-]{10,}$/u)
    expect(item).toEqual({ code: item.code, count: expected[item.code], action: item.action })
  }
  expect(report).toEqual({ ...result, platform: process.platform, node: process.version, projectHistory: {
    coverage: history.coverage, projects: 1, signals: history.signals,
  } })
  await saveEvidence(name, { ...report, exit: 0, inventoryUnchanged: true })
}

/**
 * Check that a partial restore reports a failure without reading or changing the incomplete home.
 * @param directory - Fresh parent owned by this test.
 */
export async function diagnoseInterruptedRestore(directory: string) {
  const home = join(directory, 'interrupted')
  const path = join(directory, 'interrupted-diagnosis.json')
  const marker = join(home, '.pcs-restore-pending')
  const sentinel = 'PRIVATE-INCOMPLETE-HOME'
  await mkdir(home)
  await writeFile(marker, sentinel)
  const result = command(directory, home, 1, 'diagnose', path)
  expect(result.release).toMatch(/^[\w.+-]+$/u)
  expect(result).toEqual({ release: result.release, status: 'interrupted', files: 0, sessions: 0, bytes: 0 })
  const raw = await readFile(path, 'utf8')
  for (const value of [directory, sentinel]) expect(raw).not.toContain(value)
  const report = JSON.parse(raw) as { action: string }
  expect(report.action).toContain('new home')
  expect(report).toEqual({ ...result, platform: process.platform, node: process.version, action: report.action })
  expect(await readFile(marker, 'utf8')).toBe(sentinel)
  await saveEvidence('F07', { ...report, exit: 1, markerUnchanged: true })
}
