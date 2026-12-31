/** Closed-home PCS snapshots of project records, memory, attachments and immutable Session generations. */
import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, rmdirSync } from 'node:fs'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ProjectDiagnostics } from './project-diagnostics.ts'
import { inspectInstallation, installationRoot } from './local-installation.ts'
import { createExample, exampleTotals } from './local-example.ts'

const messages = {
  'storage-incompatible': 'Stop the upgrade. Check workspace, project and memory records in the original build. Keep the backup closed.',
  'source-mismatch': 'Stop the upgrade. Check the primary Session directory, project evidence and confirmed memory against the original backup.',
  'session-encoding': 'Stop the upgrade. The Web Session compression must match the backup.',
  'session-layout': 'Unrecognized or mixed Session layout. Keep the original home and verify a matching snapshot.',
  'session-incompatible': 'Do not upgrade. Use the original release to inspect the affected sessions or select a compatible backup.',
  installation: 'Unable to verify the Windows package. Keep the data home closed and use a complete independent copy.',
  'shadow-invalid': 'Check the original memory report, matching evaluation sheet and numeric measurements.',
  'shadow-incomplete': 'Complete the missing observation dates and independent evaluation before comparing cutoffs.',
  'example-invalid': 'Cannot read the two example tables. Check the column names and rows for A and B.',
  'example-mismatch': 'Sample totals do not reconcile. Review the batch differences before using the report.',
  usage: 'Use pcs --help for local data, sample and package operations.',
  empty: 'No local project or Session data found. Check PCS_HOME and the selected storage layout.',
  busy: 'Close PCS and wait for pending storage writes. Check the original home before retrying.',
  overlap: 'Use a separate directory outside the source and the current PCS home.',
  'destination-exists': 'The destination already exists. Choose a new name. No existing copy was replaced.',
  'release-mismatch': 'Use the original PCS build that created the snapshot. Restore a separate copy before upgrading.',
  damaged: 'The snapshot is incomplete or changed. Keep the original home and verify another copy.',
  unsupported: 'Unsupported storage layout or linked file. Use an independent local directory and check the storage configuration.',
  'project-damaged': 'Cannot read the project data. Keep the original home closed and check a verified backup.',
  'project-version': 'Unsupported project version. Use the release that wrote the data and keep the original home closed.',
  'project-too-large': 'Diagnostics read project documents up to 16 MiB. Keep the original data and use backup to copy it intact.',
  'snapshot-home': 'This directory belongs to a snapshot. Verify it and restore into a new PCS home before starting.',
  interrupted: 'This restore did not finish. Keep this directory closed and restore the verified snapshot into a new home.',
  io: 'Could not read or write the local data. Check available space and the selected directories. Keep incomplete copies closed.',
}

type Code = keyof typeof messages
type Entry = { file: string; bytes: number; sha256: string }
type Inventory = { records: Entry[]; files: number; sessions: number; bytes: number; digest: string }
type WebPreview = Awaited<ReturnType<typeof import('@deepseek-ai/dsh-web-app').prepareWebStoragePreview>>
type Summary = {
  status: Code | 'ready'
  release: string
  files: number
  sessions: number
  bytes: number
  digest?: string
  snapshotRelease?: string
  snapshotBuild?: string
  targetCompression?: import('@deepseek-ai/dsh-session-persistence-jsonl').JsonlCompression
  generations?: Awaited<ReturnType<typeof import('@deepseek-ai/dsh-session-persistence-jsonl').previewSessionUpgrade>>
  projectRecords?: number
  memoryFile?: boolean
  storage?: ReturnType<WebPreview['finish']>
  shadow?: Awaited<ReturnType<typeof import('@deepseek-ai/dsh-web-app').previewShadowCalibration>>['shadow']
  action?: string
}

class LocalDataError extends Error {
  constructor(readonly code: Code) {
    super(messages[code])
    this.name = 'LocalDataError'
  }
}

function isIo(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

async function entry(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (isIo(error, 'ENOENT')) return undefined
    throw error
  }
}

async function checkRoot(path: string): Promise<string> {
  const stat = await entry(path)
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new LocalDataError('unsupported')
  return realpath(path)
}

function contains(root: string, path: string): boolean {
  const child = relative(root, path)
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep))
}

async function destination(path: string, roots: string[]): Promise<string> {
  const absolute = resolve(path)
  const target = join(await checkRoot(dirname(absolute)), basename(absolute))
  const installed = installationRoot()
  if (installed && contains(installed, target)) throw new LocalDataError('overlap')
  for (const root of roots) {
    if (contains(root, target) || contains(target, root)) throw new LocalDataError('overlap')
  }
  if (await entry(target)) throw new LocalDataError('destination-exists')
  return target
}

const markerPattern = /^\.pcs-active-(\d+)-[\w-]+$/u
const gate = '.pcs-maintenance'

async function exclusive<T>(home: string, operation: () => Promise<T>): Promise<T> {
  const file = join(home, gate)
  try {
    return await withFileLock(file, operation, { waitMs: 0 })
  } catch (error) {
    if (error instanceof LocalDataError) throw error
    if (await entry(file + '.lock')) throw new LocalDataError('busy')
    throw error
  }
}

function checkHolder(name: string): void {
  if (!name.startsWith('.pcs-active-')) return
  const pid = Number(markerPattern.exec(name)?.[1])
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new LocalDataError('busy')
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (isIo(error, 'ESRCH')) return
    throw new LocalDataError('busy')
  }
  throw new LocalDataError('busy')
}

/**
 * Register a standalone writer before the first profile mutation. Multiple live profiles
 * may coexist. A stopped process no longer bars backup even after an abrupt exit.
 * @param home - The configured application data directory.
 * @returns Release once the Host and its storage writers have stopped.
 */
export async function openStandaloneHome(home: string): Promise<() => void> {
  try {
    await requireRestoredHome(home)
    await mkdir(home, { recursive: true })
    const path = join(home, '.pcs-active-' + String(process.pid) + '-' + randomUUID())
    await exclusive(home, async () => {
      await requireRestoredHome(home)
      await mkdir(path)
    })
    const release = (): void => {
      process.off('exit', release)
      try {
        rmdirSync(path)
      } catch (error) {
        if (!isIo(error, 'ENOENT')) process.stderr.write('pcs: Could not release the local data marker. Close PCS before backup.\n')
      }
    }
    process.once('exit', release)
    return release
  } catch (error) {
    if (error instanceof LocalDataError) throw error
    throw new LocalDataError('io')
  }
}

// Bound the offline JSON parser per document. The streaming backup path has no such limit.
const diagnosticDocumentLimit = 16 * 1024 * 1024

async function hashFile(path: string, file: string, history?: ProjectDiagnostics): Promise<string> {
  const hash = createHash('sha256')
  const layout = history?.layoutOf(file)
  if (layout === 'unsupported') throw new LocalDataError('unsupported')
  const chunks: Buffer[] = []
  let length = 0
  const stream: AsyncIterable<Buffer> = createReadStream(path)
  for await (const chunk of stream) {
    hash.update(chunk)
    if (layout === undefined) continue
    length += chunk.length
    if (length > diagnosticDocumentLimit) throw new LocalDataError('project-too-large')
    chunks.push(chunk)
  }
  if (layout !== undefined && history !== undefined) {
    const destination = layout === 'per-record' ? file.slice(file.lastIndexOf('/') + 1, -'.json'.length) : undefined
    const failure = history.add(layout, Buffer.concat(chunks, length), destination)
    if (failure) throw new LocalDataError(failure)
  }
  return hash.digest('hex')
}

const sessionLog = /^sessions\/[^/]+\/[^/]+\/session(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/u
const attachment = /^attachments\/v1\/(objects|file-objects|files|request-images)\/([a-f0-9]{2})\/([a-f0-9]{64})(?:\/([^/]+))?$/u
const selectedUnits = new Set(['project', 'project.json', 'workspace', 'workspace.json', 'memory.sqlite'])
const selectedRoots = new Set(['storages', 'sessions', 'attachments'])
const journal = /^memory\.sqlite-(?:shm|wal|journal)$/u

async function inventory(root: string, mode: 'home' | 'restore' | 'snapshot', history?: ProjectDiagnostics): Promise<Inventory> {
  const records: Entry[] = []
  const sessions = new Set<string>()
  const links = new Map<string, { seen: number; total: number; digest: string }>()
  const namedFiles = new Set<string>()
  const fileObjects = new Set<string>()
  let bytes = 0
  const visit = async (parent: string): Promise<void> => {
    const children = await readdir(join(root, parent))
    for (const name of children.sort()) {
      if (mode === 'home' && parent === '') checkHolder(name)
      if (parent === 'storages' && journal.test(name)) throw new LocalDataError('busy')
      if ((parent === '' && !selectedRoots.has(name)) || (parent === 'storages' && !selectedUnits.has(name))) {
        if (mode !== 'home' && !(mode === 'restore' && parent === '' && name === pending)) throw new LocalDataError('damaged')
        continue
      }
      const file = parent ? parent + '/' + name : name
      if (name.includes('\\') || name.includes(':') || name.endsWith('.tmp')) throw new LocalDataError('unsupported')
      const path = join(root, file)
      const stat = await lstat(path)
      if (stat.isSymbolicLink()) throw new LocalDataError('unsupported')
      if (stat.isDirectory()) {
        if (file.split('/').length > 8) throw new LocalDataError('unsupported')
        await visit(file)
        continue
      }
      if (!stat.isFile()) throw new LocalDataError('unsupported')
      const matched = attachment.exec(file)
      if (stat.nlink !== 1) {
        if (mode !== 'home' || matched?.[3] === undefined || (matched[1] !== 'files' && matched[1] !== 'file-objects')) {
          throw new LocalDataError('unsupported')
        }
        const { dev, ino, nlink } = await lstat(path, { bigint: true })
        const identity = String(dev) + '/' + String(ino)
        const group = links.get(identity) ?? { seen: 0, total: Number(nlink), digest: matched[3] }
        if (group.digest !== matched[3] || group.total !== stat.nlink) throw new LocalDataError('unsupported')
        group.seen++
        links.set(identity, group)
      }
      if (sessionLog.test(file)) {
        sessions.add(dirname(file))
      } else if (!/^storages\/(?:(?:workspace|project)(?:\/[^/]+){0,2}\.json|memory\.sqlite)$/u.test(file)
        && !matched) {
        throw new LocalDataError('unsupported')
      }
      const sha256 = await hashFile(path, file, history)
      if (matched) {
        const [, kind, prefix, digest, alias] = matched
        if (!digest || prefix !== digest.slice(0, 2) || (kind === 'files') !== (alias !== undefined)) {
          throw new LocalDataError('unsupported')
        }
        if (kind !== 'request-images' && digest !== sha256) throw new LocalDataError('damaged')
        if (kind === 'files') namedFiles.add(sha256)
        if (kind === 'file-objects') fileObjects.add(sha256)
      }
      const after = await lstat(path)
      if (after.nlink !== stat.nlink || after.dev !== stat.dev) throw new LocalDataError('busy')
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ino !== stat.ino) throw new LocalDataError('busy')
      records.push({ file, bytes: stat.size, sha256 })
      bytes += stat.size
    }
  }
  await visit('')
  for (const group of links.values()) {
    if (group.seen !== group.total) throw new LocalDataError('unsupported')
  }
  for (const digest of namedFiles) {
    if (!fileObjects.has(digest)) throw new LocalDataError('damaged')
  }
  if (records.length === 0) throw new LocalDataError('empty')
  const digest = createHash('sha256').update(JSON.stringify(records)).digest('hex')
  return { records, files: records.length, bytes, sessions: sessions.size, digest }
}

async function copyInventory(source: string, target: string, original: Inventory, restoring: boolean): Promise<void> {
  for (const { file } of original.records) {
    const from = join(source, file)
    const to = join(target, file)
    if (await realpath(from) !== from) throw new LocalDataError('unsupported')
    await mkdir(dirname(to), { recursive: true })
    await copyFile(from, to, constants.COPYFILE_EXCL)
  }
  if ((await inventory(target, restoring ? 'restore' : 'snapshot')).digest !== original.digest) throw new LocalDataError('damaged')
  if ((await inventory(source, restoring ? 'snapshot' : 'home')).digest !== original.digest) throw new LocalDataError('busy')
}

function summary(release: string, data: Inventory): Summary {
  return { release, status: 'ready', files: data.files, sessions: data.sessions, bytes: data.bytes, digest: data.digest }
}

async function packagedBuild(release: string): Promise<string | undefined> {
  if (!installationRoot()) return
  try {
    return (await inspectInstallation(release)).manifestSha256
  } catch (_error) {
    // Never bind a new backup or restore target to an unverified runtime.
    throw new LocalDataError('installation')
  }
}

function snapshotSummary(release: string, data: Inventory, build: string | undefined) {
  return { ...summary(release, data), ...(build === undefined ? {} : { snapshotBuild: build }) }
}

async function verify(snapshot: string) {
  try {
    const root = await checkRoot(snapshot)
    const files = await readdir(root)
    if (files.length !== 2 || !files.includes('data') || !files.includes('manifest.json')) throw new LocalDataError('damaged')
    const manifest = join(root, 'manifest.json')
    const stat = await lstat(manifest)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw new LocalDataError('damaged')
    const info: unknown = JSON.parse(await readFile(manifest, 'utf8'))
    if (typeof info !== 'object' || !info || !('format' in info) || (info.format !== 1 && info.format !== 2) || !('release' in info)
      || typeof info.release !== 'string' || !/^[\w.+-]+$/u.test(info.release)) throw new LocalDataError('damaged')
    const data = await checkRoot(join(root, 'data'))
    const contents = await inventory(data, 'snapshot')
    const build = 'snapshotBuild' in info && typeof info.snapshotBuild === 'string' ? info.snapshotBuild : undefined
    if (info.format === 2 ? !build || !/^[a-f0-9]{64}$/u.test(build) : build !== undefined) throw new LocalDataError('damaged')
    const expected = { format: info.format, ...snapshotSummary(info.release, contents, build) }
    if (JSON.stringify(expected) !== JSON.stringify(info)) throw new LocalDataError('damaged')
    return { root, data, contents, release: info.release, build }
  } catch (_error) {
    // A missing manifest, unreadable file or different inventory cannot authorize a restore.
    throw new LocalDataError('damaged')
  }
}

const pending = '.pcs-restore-pending'
const backingUp = '.pcs-backup-pending'

async function snapshotRoot(root: string): Promise<boolean> {
  return !!await entry(join(root, backingUp))
    || (!!await entry(join(root, 'manifest.json')) && !!await entry(join(root, 'data')))
}

/**
 * Keep snapshots and partially restored homes closed before profiles or settings load.
 * @param home - Standalone PCS application directory.
 */
export async function requireRestoredHome(home: string): Promise<void> {
  try {
    const root = await entry(home) ? await realpath(home) : resolve(home)
    const installed = installationRoot()
    if (installed && contains(installed, root)) throw new LocalDataError('overlap')
    if (await entry(join(root, pending))) throw new LocalDataError('interrupted')
    if (await snapshotRoot(root) || (basename(root).toLowerCase() === 'data' && await snapshotRoot(dirname(root)))) {
      throw new LocalDataError('snapshot-home')
    }
  } catch (error) {
    if (error instanceof LocalDataError) throw error
    throw new LocalDataError('io')
  }
}

async function shadowInput(path: string, home: string): Promise<string> {
  const full = resolve(path)
  const current = await entry(full)
  if (!current?.isFile() || current.nlink !== 1 || current.size > 64 * 1024
    || relative(full, await realpath(full)) !== '') throw new LocalDataError('unsupported')
  if (contains(home, full)) throw new LocalDataError('overlap')
  const bytes = await readFile(full)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    throw new LocalDataError('shadow-invalid')
  }
}

async function shadowData(args: readonly string[], home: string, release: string): Promise<Summary> {
  const [action, input, other] = args
  if (!input || (action === 'shadow-summary' ? args.length !== 2 : !other || args.length !== 3)) throw new LocalDataError('usage')
  const root = await entry(home) ? await checkRoot(home) : resolve(home)
  const report = await shadowInput(input, root)
  const labels = action === 'shadow-compare' && other ? await shadowInput(other, root) : undefined
  const target = action === 'shadow-template' && other ? await destination(other, [root]) : undefined
  const { previewShadowCalibration } = await import('@deepseek-ai/dsh-web-app')
  const { shadow, template } = await previewShadowCalibration(report, labels).catch(() => {
    // Schema details and original document content stay outside CLI errors.
    throw new LocalDataError('shadow-invalid')
  })
  if (target) {
    if (!template?.variants.length) throw new LocalDataError('shadow-incomplete')
    await writeFile(target, JSON.stringify(template, null, 2) + '\n', { flag: 'wx' })
  }
  const status = shadow.state === 'insufficient-evidence' ? 'shadow-incomplete' : 'ready'
  return { release, status, files: labels === undefined ? 1 : 2, sessions: 0,
    bytes: Buffer.byteLength(report) + (labels === undefined ? 0 : Buffer.byteLength(labels)), shadow }
}

async function operate(args: readonly string[], home: string, release: string): Promise<Summary> {
  const [action, input, output] = args
  if (action === 'shadow-summary' || action === 'shadow-template' || action === 'shadow-compare') {
    return shadowData(args, home, release)
  }
  if (action === 'example' && args.length === 2 && input) {
    const target = await destination(input, [resolve(home)])
    return { release, status: 'ready', ...await createExample(target) }
  }
  if (action === 'check-example' && args.length === 2 && input) {
    const folder = await checkRoot(input)
    if (contains(resolve(home), folder)) throw new LocalDataError('overlap')
    try {
      const result = await exampleTotals(folder)
      const status = result.reconciliation.some(row => row.difference !== 0) ? 'example-mismatch' : 'ready'
      return { ...result, release, status }
    } catch (_error) {
      // Never echo table contents or the destination path.
      throw new LocalDataError('example-invalid')
    }
  }
  if (action === 'check-install' && args.length === 1) {
    try {
      return await inspectInstallation(release)
    } catch (_error) {
      // Neither a package path nor a manifest field belongs in a public failure.
      throw new LocalDataError('installation')
    }
  }
  if (action === 'verify' && args.length === 2 && input) {
    const source = await verify(input)
    return snapshotSummary(source.release, source.contents, source.build)
  }
  if (action === 'preflight' && input) {
    let compression: Summary['targetCompression']
    if (args.length !== 2) {
      const selected = args[3]
      if (args.length !== 4 || output !== '--session-compression'
        || (selected !== 'none' && selected !== 'zstd')) throw new LocalDataError('usage')
      compression = selected
    }
    const { JsonlCompressionSchema, previewSessionUpgrade } = await import('@deepseek-ai/dsh-session-persistence-jsonl')
    const targetCompression = JsonlCompressionSchema(compression)
    const source = await verify(input)
    const logFiles = source.contents.records.flatMap(({ file }) => sessionLog.test(file) ? [file.slice('sessions/'.length)] : [])
    const history = new ProjectDiagnostics()
    let preview: WebPreview
    try {
      const { prepareWebStoragePreview } = await import('@deepseek-ai/dsh-web-app')
      preview = await prepareWebStoragePreview(source.data, source.contents.records, diagnosticDocumentLimit)
    } catch (_error) {
      // Parser diagnostics can contain local paths or private excerpts.
      throw new LocalDataError('storage-incompatible')
    }
    let generations
    try {
      generations = await previewSessionUpgrade(join(source.data, 'sessions'), logFiles, undefined, preview.inspect)
    } catch (_error) {
      // Storage and decoder diagnostics can contain project paths or Session data.
      throw new LocalDataError('session-layout')
    }
    const observed = await inventory(source.data, 'snapshot', history)
    const final = await verify(input)
    if (observed.digest !== source.contents.digest || final.contents.digest !== observed.digest ||
      final.release !== source.release || final.build !== source.build || final.root !== source.root) throw new LocalDataError('busy')
    const { current, migrate, unsupported, unreadable } = generations
    if (current + migrate + unsupported + unreadable !== observed.sessions) throw new LocalDataError('session-layout')
    const incompatible = unsupported > 0 || unreadable > 0
    let storage
    if (!incompatible) {
      try {
        storage = preview.finish()
      } catch (_error) {
        // Keep references and message text inside the offline process.
        throw new LocalDataError('source-mismatch')
      }
      if (storage.projects !== history.report().projects) throw new LocalDataError('storage-incompatible')
    }
    const encoding = generations.compression
    const mismatch = encoding !== undefined && encoding !== targetCompression
    const status = incompatible ? 'session-incompatible' : mismatch ? 'session-encoding' : 'ready'
    const advice = encoding === 'none'
      ? 'Repeat preflight with --session-compression none and start the restored copy with pcs web --patch examples/session-jsonl.yml.'
      : 'Repeat preflight with --session-compression zstd and use the default Web storage on the restored copy.'
    return {
      ...snapshotSummary(release, observed, source.build), status, snapshotRelease: source.release, generations, targetCompression,
      ...(storage && { storage }), projectRecords: history.report().projects, memoryFile: observed.records.some(record => record.file === 'storages/memory.sqlite'),
      ...(status !== 'ready' && { action: messages[status] + (status === 'session-encoding' ? ' ' + advice : '') }),
    }
  }
  if (action === 'restore' && args.length === 3 && input && output) {
    const source = await verify(input)
    if (source.release !== release || (source.build !== undefined && source.build !== await packagedBuild(release))) {
      throw new LocalDataError('release-mismatch')
    }
    const target = await destination(output, [source.root, resolve(home)])
    await mkdir(target)
    const marker = join(target, pending)
    await exclusive(target, async () => {
      if ((await readdir(target)).some(name => name !== gate + '.lock')) throw new LocalDataError('destination-exists')
      await writeFile(marker, source.contents.digest + '\n', { flag: 'wx', flush: true })
    })
    await copyInventory(source.data, target, source.contents, true)
    const final = await verify(input)
    if (final.root !== source.root || final.release !== source.release || final.build !== source.build
      || final.contents.digest !== source.contents.digest) throw new LocalDataError('busy')
    await rename(marker, join(target, '.pcs-restored-' + randomUUID()))
    return snapshotSummary(release, source.contents, source.build)
  }
  if (action === 'diagnose' && args.length === 2 && input) {
    const target = await destination(input, [resolve(home)])
    let result: Summary
    const history = new ProjectDiagnostics()
    try {
      await requireRestoredHome(home)
      const root = await checkRoot(home)
      const { files, sessions, bytes } = await exclusive(root, async () => {
        await requireRestoredHome(root)
        return inventory(root, 'home', history)
      })
      result = { release, files, sessions, bytes, status: 'ready' }
    } catch (error) {
      result = { release, files: 0, sessions: 0, bytes: 0, status: error instanceof LocalDataError ? error.code : 'io' }
    }
    const action = result.status === 'ready' ? undefined : messages[result.status]
    const projectHistory = result.status === 'ready' ? history.report() : undefined
    await writeFile(target, JSON.stringify({ ...result, action, platform: process.platform, node: process.version, projectHistory }, null, 2) + '\n', { flag: 'wx' })
    return result
  }
  if ((action === 'backup' && args.length === 2 && input) || (action === 'inspect' && args.length === 1)) {
    await requireRestoredHome(home)
    const root = await checkRoot(home)
    if (action === 'inspect') return exclusive(root, async () => {
      await requireRestoredHome(root)
      return summary(release, await inventory(root, 'home'))
    })
    if (!input) throw new LocalDataError('usage')
    const build = await packagedBuild(release)
    return exclusive(root, async () => {
      await requireRestoredHome(root)
      const contents = await inventory(root, 'home')
      const result = snapshotSummary(release, contents, build)
      const target = await destination(input, [root])
      await mkdir(target)
      const marker = join(target, backingUp)
      await mkdir(marker)
      const data = join(target, 'data')
      await mkdir(data)
      await copyInventory(root, data, contents, false)
      const manifest = JSON.stringify({ format: build === undefined ? 1 : 2, ...result }, null, 2) + '\n'
      await writeFile(join(target, 'manifest.json'), manifest, { flag: 'wx', flush: true })
      await rmdir(marker)
      return result
    })
  }
  throw new LocalDataError('usage')
}

/**
 * Inspect or copy a stopped PCS home without loading user profiles, providers or settings.
 * @param args - Operation and explicit destination or snapshot names following the data flag.
 * @param home - Isolated PCS data root.
 * @param release - Running distribution version required for restoring a snapshot.
 * @returns Aggregate counts and a content digest, or a path-free diagnostic.
 */
export async function runLocalData(args: readonly string[], home: string, release: string): Promise<Summary> {
  try {
    return await operate(args, home, release)
  } catch (error) {
    if (error instanceof LocalDataError) throw error
    throw new LocalDataError(isIo(error, 'EEXIST') ? 'destination-exists' : 'io')
  }
}
