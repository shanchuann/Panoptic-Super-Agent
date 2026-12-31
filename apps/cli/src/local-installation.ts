/** Read-only integrity check for an assembled Windows Web directory. Never follow a manifest-supplied path. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

/**
 * Identify a self-contained application by the public command and its sibling Node distribution.
 * @returns Package root, or undefined in a source checkout and ordinary package-manager installs.
 */
export function installationRoot(): string | undefined {
  const root = resolve(import.meta.dirname, '../../../..')
  if (join(root, 'node_modules/@deepseek-ai/dsh/lib').toLowerCase() !== import.meta.dirname.toLowerCase()) return
  if (join(root, 'runtime/node.exe').toLowerCase() === process.execPath.toLowerCase()) return root
}

const checksum = /^[a-f0-9]{64}$/u
const manifestMaxBytes = 64 * 1024 * 1024

function fields(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function damaged(): never {
  throw new Error('Invalid PCS installation')
}

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256')
  const stream: AsyncIterable<Buffer> = createReadStream(file)
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

/** Match package rows to files found on disk. Never resolve an inventory string as a filesystem path. */
function inspectNotices(value: unknown, files: ReadonlyMap<string, string>, packages: ReadonlyMap<string, unknown>): number {
  if (!Array.isArray(value) || value.length === 0 || value.length !== packages.size) damaged()
  const seen = new Set<string>()
  let reviews = 0
  for (const item of value as readonly unknown[]) {
    if (!fields(item) || typeof item.path !== 'string' || seen.has(item.path)
      || typeof item.name !== 'string' || typeof item.version !== 'string' || !Array.isArray(item.notices)) damaged()
    const installed = packages.get(item.path)
    if (!fields(installed) || installed.name !== item.name || installed.version !== item.version ||
      item.declaredLicense !== (typeof installed.license === 'string' ? installed.license : null)) damaged()
    seen.add(item.path)
    for (const notice of item.notices as readonly unknown[]) {
      if (typeof notice !== 'string' || !files.has(item.path + '/' + notice)) damaged()
    }
    const parent = item.inherited
    if (parent !== undefined && ((parent !== 'LICENSE' && parent !== 'native/system/LICENSE') || !files.has(parent))) damaged()
    const needsReview = !item.notices.length && parent === undefined
    if (item.needsNoticeReview !== needsReview) damaged()
    const supplement = item.supplementalNotice
    const name = 'licenses/PCS-NOTICE.txt'
    const digest = files.get(item.path + '/' + name)
    if (supplement !== undefined || digest !== undefined) {
      if (!fields(supplement) || supplement.file !== name || !digest || supplement.sha256 !== digest
        || typeof supplement.reference !== 'string' || !supplement.reference.trim() || parent !== undefined
        || supplement.review !== needsReview || (!needsReview && (item.notices.length !== 1 || item.notices[0] !== name))) damaged()
    }
    if (needsReview) reviews++
  }
  return reviews
}

/**
 * Inspect the directory of the bundled runtime, independently of the working directory or current data home.
 * @param release - Running version from the PCS runtime.
 * @returns Content counts, inventory and manifest digests, plus the number of pending notice reviews.
 */
export async function inspectInstallation(release: string) {
  const runtime = dirname(process.execPath)
  if (basename(runtime) !== 'runtime' || basename(process.execPath).toLowerCase() !== 'node.exe'
    || (await lstat(runtime)).isSymbolicLink()) damaged()
  return inspectInstallationFiles(await realpath(dirname(runtime)), release)
}

/**
 * Compare files discovered under the program directory with the release manifest and notice inventories.
 * @param root - Physical installation directory derived from the running bundled Node executable.
 * @param release - Running PCS version.
 * @returns Verified digests and file and notice counts for this directory.
 */
export async function inspectInstallationFiles(root: string, release: string) {
  const manifest = join(root, 'release.json')
  const stat = await lstat(manifest)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > manifestMaxBytes) damaged()
  const original = await readFile(manifest)
  const info: unknown = JSON.parse(original.toString('utf8'))
  if (!fields(info) || info.format !== 'pcs.windows-web' || info.version !== 1 || info.release !== release
    || info.platform !== process.platform || info.architecture !== process.arch || info.node !== process.versions.node
    || typeof info.revision !== 'string' || !/^[a-f0-9]{40,64}$/u.test(info.revision)
    || typeof info.browser !== 'string' || !checksum.test(info.browser) || typeof info.lock !== 'string' || !checksum.test(info.lock)
    || typeof info.reviewRequired !== 'number' || !Number.isSafeInteger(info.reviewRequired) || info.reviewRequired < 0
    || !Array.isArray(info.entries) || info.entries.length !== info.files || typeof info.digest !== 'string'
    || !checksum.test(info.digest) || createHash('sha256').update(JSON.stringify(info.entries)).digest('hex') !== info.digest) damaged()

  const folders = new Set<string>()
  const pending = new Map<string, { bytes: number; sha256: string }>()
  const rows: readonly unknown[] = info.entries
  for (const item of rows) {
    if (!fields(item) || typeof item.file !== 'string' || typeof item.bytes !== 'number'
      || !Number.isSafeInteger(item.bytes) || item.bytes < 0 || typeof item.sha256 !== 'string'
      || !checksum.test(item.sha256) || pending.has(item.file)) damaged()
    pending.set(item.file, { bytes: item.bytes, sha256: item.sha256 })
    const parts = item.file.split('/')
    if (parts.some(part => !part || part === '.' || part === '..' || /[:\\]/u.test(part))) damaged()
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'))
  }
  for (const file of ['pcs.cmd', 'runtime/node.exe', 'runtime/LICENSE', 'packages.json', 'notice-review.json', 'LICENSE', 'NOTICE',
    'README.md', 'README.zh.md', 'RECOVERY.md', 'RECOVERY.zh.md', 'CHANGES.md', 'CHANGES.zh.md',
    'examples/memory-shadow.yml', 'examples/local.yml', 'examples/roles.yml', 'examples/sandbox.yml', 'examples/session-jsonl.yml',
    'sample/brief.md', 'sample/counts.csv', 'sample/queue.csv',
    'native/system/LICENSE', 'TRIAL.md', 'TRIAL.zh.md', 'trial.csv',
    'THIRD_PARTY_NOTICES.md', 'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html']) {
    if (!pending.has(file)) damaged()
  }
  let bytes = 0
  const supplied = new Map<string, string>()
  const packages = new Map<string, unknown>()
  const metadata = new Map<string, unknown>()
  const queue = (await readdir(root)).filter(file => file !== 'release.json')
  const inspect = async (file: string) => {
    const path = join(root, file)
    const entry = await lstat(path)
    if (entry.isSymbolicLink()) damaged()
    if (entry.isDirectory()) {
      if (!folders.has(file)) damaged()
      for (const name of await readdir(path)) queue.push(file + '/' + name)
      return
    }
    const expected = pending.get(file)
    if (!entry.isFile() || entry.nlink !== 1 || !expected || entry.size !== expected.bytes) damaged()
    const packageFile = /^(?:node_modules\/(?:@[^/]+\/)?[^/]+\/)+package\.json$/u.test(file)
    const document = packageFile || file === 'packages.json' || file === 'notice-review.json'
    if (document || entry.size <= 64 * 1024) {
      if (entry.size > manifestMaxBytes) damaged()
      const content = await readFile(path)
      if (content.byteLength !== expected.bytes || createHash('sha256').update(content).digest('hex') !== expected.sha256) damaged()
      if (document) {
        const value: unknown = JSON.parse(content.toString('utf8'))
        if (packageFile) packages.set(file.slice(0, -'/package.json'.length), value)
        else metadata.set(file, value)
      }
    } else if (await fileHash(path) !== expected.sha256) damaged()
    supplied.set(file, expected.sha256)
    bytes += entry.size
    pending.delete(file)
  }
  // Bound open files and drain all current reads before reporting a failure.
  while (queue.length) {
    const results = await Promise.allSettled(queue.splice(-8).map(inspect))
    if (results.some(result => result.status === 'rejected')) damaged()
  }
  if (pending.size || bytes !== info.bytes || !(await readFile(manifest)).equals(original)) damaged()
  const cli = packages.get('node_modules/@deepseek-ai/dsh')
  const web = packages.get('node_modules/@deepseek-ai/dsh-web-frontend')
  if (!fields(cli) || cli.name !== '@deepseek-ai/dsh' || cli.version !== release || !fields(cli.bin)
    || typeof cli.bin.pcs !== 'string' || !/^lib\/[a-zA-Z0-9_-]+\.js$/u.test(cli.bin.pcs)
    || !supplied.has('node_modules/@deepseek-ai/dsh/' + cli.bin.pcs)
    || !fields(web) || web.name !== '@deepseek-ai/dsh-web-frontend') damaged()
  const inventory = metadata.get('packages.json')
  const review = metadata.get('notice-review.json')
  if (!Array.isArray(inventory) || inspectNotices(inventory, supplied, packages) !== info.reviewRequired) damaged()
  const unresolved = (inventory as readonly unknown[]).filter(fields).filter(item => item.needsNoticeReview)
    .map(({ name, version, path, declaredLicense }) => ({ name, version, path, declaredLicense }))
  if (JSON.stringify(unresolved) !== JSON.stringify(review)) damaged()
  return {
    status: 'ready' as const, release, revision: info.revision, files: info.entries.length, bytes, sessions: 0,
    digest: info.digest, manifestSha256: createHash('sha256').update(original).digest('hex'), noticeReviews: info.reviewRequired,
  }
}
