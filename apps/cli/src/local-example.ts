/** Explicit, local teaching project. Never register it, launch a model or execute code in the selected folder. */
import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { installationRoot } from './local-installation.ts'

const sourceFiles = ['counts.csv', 'queue.csv', 'brief.md'] as const

function exampleDirectory(): string {
  const installed = installationRoot()
  if (installed) return join(installed, 'sample')
  return resolve(import.meta.dirname, '../../../.ome/evidence/REL-001/sample')
}

/**
 * Copy the three static inputs to an absent directory. Write the brief last.
 * @param target - New, non-overlapping directory chosen by the owner.
 * @returns Counts and a digest of the input files, without project paths.
 */
export async function createExample(target: string) {
  const inputs = await Promise.all(sourceFiles.map(async (file) => {
    const bytes = await readFile(join(exampleDirectory(), file))
    if (!bytes.length || bytes.length > 16_384) throw new Error('Invalid PCS sample')
    return { file, bytes }
  }))
  await mkdir(target)
  const digest = createHash('sha256')
  let bytes = 0
  for (const item of inputs) {
    await writeFile(join(target, item.file), item.bytes, { flag: 'wx' })
    bytes += item.bytes.length
    digest.update(item.file).update('\0').update(item.bytes)
  }
  return { files: inputs.length, sessions: 0, bytes, digest: digest.digest('hex') }
}

async function table(directory: string, file: string, header: string) {
  const path = join(directory, file)
  const initial = await lstat(path)
  if (!initial.isFile() || initial.nlink !== 1) throw new Error('Invalid sample file')
  const handle = await open(path, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.ino !== initial.ino || stat.dev !== initial.dev || stat.size > 4096 || stat.nlink !== 1) throw new Error('Invalid sample table')
    const buffer = Buffer.alloc(4097)
    const { bytesRead } = await handle.read(buffer)
    const current = await handle.stat()
    if (bytesRead !== stat.size || current.size !== stat.size || current.mtimeMs !== stat.mtimeMs
      || current.ctimeMs !== stat.ctimeMs || current.nlink !== 1) throw new Error('Sample table changed')
    const [first, ...rows] = buffer.toString('utf8', 0, bytesRead).trimEnd().split(/\r?\n/u)
    if (first !== header || rows.length !== 2) throw new Error('Unrecognized sample table')
    const batches = new Map<string, { a: number; b: number; line: number }>()
    for (const [index, row] of rows.entries()) {
      const match = /^([AB]),(\d{1,9}),(\d{1,9})$/u.exec(row)
      if (!match?.[1] || batches.has(match[1])) throw new Error('Unrecognized sample batch')
      batches.set(match[1], { a: Number(match[2]), b: Number(match[3]), line: index + 2 })
    }
    return {
      bytes: bytesRead, batches, source: { file, sha256: createHash('sha256').update(buffer.subarray(0, bytesRead)).digest('hex') },
    }
  } finally {
    await handle.close()
  }
}

/**
 * Calculate independent totals for the two fixed CSV inputs. This never approves a report or a project step.
 * @param directory - Owner-selected copy of the project sample.
 * @returns Per-batch differences, source hashes and rows, and the ratio before rounding.
 */
export async function exampleTotals(directory: string) {
  const counts = await table(directory, 'counts.csv', 'batch,received,completed')
  const queue = await table(directory, 'queue.csv', 'batch,waiting,excluded')
  const totals = { received: 0, completed: 0, waiting: 0, excluded: 0 }
  const reconciliation = []
  for (const [batch, { a: received, b: completed, line: countsLine }] of counts.batches) {
    const item = queue.batches.get(batch)
    if (!item) throw new Error('Missing sample batch')
    const { a: waiting, b: excluded } = item
    totals.received += received
    totals.completed += completed
    totals.waiting += waiting
    totals.excluded += excluded
    reconciliation.push({ batch, countsLine, queueLine: item.line, difference: completed + waiting + excluded - received })
  }
  const sources = [counts.source, queue.source]
  const completionRatio = totals.received === 0 ? null : totals.completed / totals.received
  return { files: 2, sessions: 0, bytes: counts.bytes + queue.bytes, sources, totals, completionRatio, reconciliation }
}
