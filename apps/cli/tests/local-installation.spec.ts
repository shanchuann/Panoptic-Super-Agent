/** Synthetic, non-executable Windows delivery trees. The caller uses only a case-owned directory. */
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { inspectInstallationFiles } from '../src/local-installation.ts'

const carrier = 'node_modules/@deepseek-ai/dsh'
const frontend = 'node_modules/@deepseek-ai/dsh-web-frontend'
const release = '1.2.3'
const launcher = carrier + '/lib/pcs.js'
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')

const supplementPath = 'licenses/PCS-NOTICE.txt'
const terms = 'Synthetic package permission text'
type SupplementCase = 'resolved' | 'unresolved' | 'missing' | 'unlisted' | 'foreign' | 'digest' | 'uncredited' | 'concealed'

async function delivery(options: {
  omit?: string
  changedReview?: boolean
  changedPackage?: boolean
  supplement?: SupplementCase
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'pcs-install-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const kind = options.supplement
  const unresolved = kind === 'unresolved'
  const rows = [carrier, frontend].map(path => ({
    name: path.slice('node_modules/'.length), version: release, path, declaredLicense: 'MIT',
    ...(!kind || path !== frontend ? { notices: [], needsNoticeReview: false, inherited: 'LICENSE' } : {
      notices: unresolved || kind === 'missing' ? [] : [supplementPath],
      needsNoticeReview: unresolved || kind === 'missing',
      ...kind !== 'unlisted' && { supplementalNotice: {
        file: kind === 'foreign' ? '../dsh/LICENSE' : supplementPath,
        reference: kind === 'uncredited' ? ' ' : 'Sample package license',
        sha256: digest(kind === 'digest' ? 'other' : terms),
        review: unresolved || kind === 'concealed' || kind === 'missing',
      } },
    }),
  }))
  const review = rows.filter(item => item.needsNoticeReview).map(({ name, version, path, declaredLicense }) =>
    ({ name, version, path, declaredLicense }))
  const files = new Map<string, string>([
    'pcs.cmd', 'runtime/LICENSE', 'LICENSE', 'NOTICE', 'native/system/LICENSE',
    'README.md', 'README.zh.md', 'CHANGES.md', 'CHANGES.zh.md', 'RECOVERY.md', 'RECOVERY.zh.md',
    'TRIAL.md', 'TRIAL.zh.md', 'trial.csv', 'examples/memory-shadow.yml', 'examples/local.yml', 'examples/roles.yml', 'examples/sandbox.yml',
    'examples/session-jsonl.yml', 'sample/brief.md', 'sample/counts.csv', 'sample/queue.csv', 'THIRD_PARTY_NOTICES.md',
    frontend + '/dist/index.html', launcher,
  ].map(file => [file, 'example']))
  files.set('runtime/node.exe', 'a'.repeat(128 * 1024))
  if (kind && kind !== 'missing') files.set(frontend + '/' + supplementPath, terms)
  files.set('packages.json', JSON.stringify(rows))
  files.set('notice-review.json', JSON.stringify(options.changedReview ? rows : review))
  for (const item of rows) {
    files.set(item.path + '/package.json', JSON.stringify({
      name: item.name, version: options.changedPackage ? '0.0.1' : release, license: 'MIT',
      ...(item.path === carrier && { bin: { pcs: 'lib/pcs.js' } }),
    }))
  }
  if (options.omit) expect(files.delete(options.omit)).toBe(true)
  const entries = []
  for (const [file, content] of files) {
    const target = join(root, file)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content, { flag: 'wx' })
    entries.push({ file, bytes: Buffer.byteLength(content), sha256: digest(content) })
  }
  const record = {
    format: 'pcs.windows-web', version: 1, release, revision: 'a'.repeat(40),
    platform: process.platform, architecture: process.arch, node: process.versions.node,
    browser: digest('browser'), lock: digest('lock'), reviewRequired: review.length,
    files: entries.length, bytes: entries.reduce((n, entry) => n + entry.bytes, 0), digest: digest(JSON.stringify(entries)), entries,
  }
  await writeFile(join(root, 'release.json'), JSON.stringify(record), { flag: 'wx' })
  return { root, record, check: () => inspectInstallationFiles(root, release) }
}

it('verifies all bundled launch files and reports digests without changing a file', async () => {
  const { root, record, check } = await delivery()
  const original = await readFile(join(root, 'release.json'))
  const names = await readdir(root, { recursive: true })
  await expect(check()).resolves.toMatchObject({
    status: 'ready', files: record.files, bytes: record.bytes, digest: record.digest, noticeReviews: 0, manifestSha256: digest(original),
  })
  expect(await readFile(join(root, 'release.json'))).toEqual(original)
  expect(await readdir(root, { recursive: true })).toEqual(names)
})

it.each(['resolved', 'unresolved'] as const)('retains the %s notice review state', async (supplement) => {
  const { check } = await delivery({ supplement })
  await expect(check()).resolves.toMatchObject({ noticeReviews: supplement === 'unresolved' ? 1 : 0 })
})

it.each(['missing', 'unlisted', 'foreign', 'digest', 'uncredited', 'concealed'] as const)(
  'rejects a %s supplement even when the containing inventory has a fresh digest', async (supplement) => {
    const { check } = await delivery({ supplement })
    await expect(check()).rejects.toThrow('Invalid PCS installation')
  },
)

it.each(['TRIAL.md', 'TRIAL.zh.md', 'trial.csv', 'native/system/LICENSE', launcher, 'examples/session-jsonl.yml', 'examples/memory-shadow.yml'])(
  'refuses a self-consistent inventory missing %s', async (omit) => {
    const { check } = await delivery({ omit })
    await expect(check()).rejects.toThrow('Invalid PCS installation')
  },
)

it.each(['extra', 'small', 'large', 'duplicate', 'review', 'package'] as const)(
  'rejects %s file or inventory drift and leaves the evidence available', async (kind) => {
    const { root, check } = await delivery({ changedPackage: kind === 'package', changedReview: kind === 'review' })
    if (kind === 'extra') await writeFile(join(root, 'unlisted.txt'), 'extra')
    if (kind === 'small') await writeFile(join(root, 'README.md'), 'changed')
    if (kind === 'large') await writeFile(join(root, 'runtime/node.exe'), 'b'.repeat(128 * 1024))
    if (kind === 'duplicate') await link(join(root, 'LICENSE'), join(root, 'copy.txt'))
    const names = await readdir(root, { recursive: true })
    await expect(check()).rejects.toThrow('Invalid PCS installation')
    expect(await readdir(root, { recursive: true })).toEqual(names)
  },
)
