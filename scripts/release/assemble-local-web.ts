/** Assemble one local Windows Web directory without package installation, publishing or postinstall hooks. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { copyFile, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { readClientBuildRecord } from '../client-build-environment.ts'
import { localWebPackages, type RuntimePackage } from './local-web-packages.ts'
import { noticeSupplement, verifyNotice } from './notice-supplements.ts'

const legalName = /^(?:license|licence|copying|copyright|notice|third[-_ ]party)(?:$|[-_ .])/iu
const noShip = /(?:^|\/)(?:node_modules|\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.yarnrc|\.aws|\.ssh|\.cache|coverage|__tests__)(?:\/|$)/iu
const excluded = /(?:\.(?:map|tsbuildinfo|d\.[cm]?ts|key|pfx|p12|kdbx|sqlite|sqlite-wal|sqlite-shm|log)|^.*npm-debug\.log)$/iu
const root = realpathSync.native(resolve(import.meta.dirname, '../..'))

function matches(file: string, rule: string): boolean {
  const clean = rule.replace(/\/+$/u, '')
  return file === clean || matchesGlob(file, clean) || matchesGlob(file, clean + '/**')
}

function runtimeFiles(item: RuntimePackage): string[] {
  const rules = item.meta.files ?? []
  const include = rules.filter(rule => !rule.startsWith('!') && !/^src(?:\/|$)/u.test(rule))
  const omit = rules.filter(rule => rule.startsWith('!')).map(rule => rule.slice(1))
  if (item.local && !include.length) throw new Error('Missing publish file rules for ' + item.meta.name)
  const files: string[] = []
  const visit = (parent: string): void => {
    const entries = readdirSync(join(item.location, parent), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))
    for (const entry of entries) {
      const file = parent ? parent + '/' + entry.name : entry.name
      if (noShip.test(file) || excluded.test(file)) continue
      const legal = legalName.test(entry.name)
      if (item.local) {
        if (!parent && file !== 'package.json' && !legal
          && !include.some(pattern => pattern.startsWith(file + '/') || matches(file, pattern))) continue
        if (omit.some(pattern => matches(file, pattern))) continue
        if (!entry.isDirectory() && !legal && file !== 'package.json' && !include.some(pattern => matches(file, pattern))) continue
      } else if (!parent && /^(?:tests?|examples?|benchmarks?|fixtures?)$/iu.test(file)) continue
      if (entry.isSymbolicLink()) throw new Error('Package contains a runtime link: ' + item.meta.name)
      if (entry.isDirectory()) visit(file)
      else if (entry.isFile()) files.push(file)
      else throw new Error('Non-regular package file: ' + item.meta.name)
    }
  }
  visit('')
  if (!files.includes('package.json') || files.length < 2) throw new Error('Empty runtime package: ' + item.meta.name)
  return files
}

function carriesNotice(item: RuntimePackage, file: string): boolean {
  if (legalName.test(basename(file)) || file.startsWith('licenses/')) return true
  if (!/^readme(?:\.md|\.txt)?$/iu.test(file)) return false
  const source = readFileSync(join(item.location, file), 'utf8')
  return /copyright\s+(?:\(c\)|©|[0-9])/iu.test(source) && /permission is hereby granted/iu.test(source)
    && /the software is provided/iu.test(source) && /liability|liable/iu.test(source)
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256')
  const stream: AsyncIterable<Buffer> = createReadStream(path)
  for await (const chunk of stream) hash.update(chunk)
  return hash.digest('hex')
}

function revision(): string {
  const git = (...args: string[]) => execFileSync('git', args, {
    encoding: 'utf8', cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  const head = git('rev-parse', 'HEAD')
  if (!/^[a-f0-9]{40,64}$/u.test(head) || git('--no-optional-locks', 'status', '--porcelain', '--untracked-files=all')) {
    throw new Error('Build from a clean independent checkout. Preserve the working copy and assemble elsewhere.')
  }
  return head
}

function destination(input: string): string {
  if (!isAbsolute(input)) throw new Error('Supply a new absolute output directory.')
  const target = join(realpathSync.native(dirname(input)), basename(input))
  const suffix = relative(root, target)
  if (existsSync(target) || (!isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep))) {
    throw new Error('Use a new directory outside this checkout.')
  }
  return target
}

interface Entry {
  file: string
  bytes: number
  sha256: string
}

function localLauncher(bin: string): string {
  if (!/^lib\/[a-zA-Z0-9_-]+\.js$/u.test(bin)) throw new Error('Unexpected public PCS entry point.')
  const entry = 'node_modules\\@deepseek-ai\\dsh\\' + bin.replaceAll('/', '\\')
  return [
    '@echo off', 'setlocal DisableDelayedExpansion',
    'if not exist "%~dp0release.json" exit /b 1',
    'set "NODE_OPTIONS="', 'set "NODE_PATH="', 'set "PATH=%~dp0runtime;%PATH%"',
    '"%~dp0runtime\\node.exe" --no-global-search-paths "%~dp0' + entry + '" %*',
    'exit /b %ERRORLEVEL%', '',
  ].join('\r\n')
}

const materials = [
  'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'native/system/LICENSE',
  'delivery/windows/README.md', 'delivery/windows/README.zh.md',
  'delivery/windows/CHANGES.md', 'delivery/windows/CHANGES.zh.md',
  'delivery/windows/RECOVERY.md', 'delivery/windows/RECOVERY.zh.md',
  'delivery/windows/TRIAL.md', 'delivery/windows/TRIAL.zh.md', 'delivery/windows/trial.csv',
  'delivery/windows/examples/memory-shadow.yml',
  'delivery/windows/examples/local.yml', 'delivery/windows/examples/roles.yml',
  'delivery/windows/examples/sandbox.yml', 'delivery/windows/examples/session-jsonl.yml',
  '.ome/evidence/REL-001/sample/brief.md', '.ome/evidence/REL-001/sample/counts.csv',
  '.ome/evidence/REL-001/sample/queue.csv',
] as const

/**
 * Make one self-contained Windows x64 directory. A partial copy is kept without a public launch command.
 * @param output - New directory outside the repository.
 * @returns Package identity and inventory digest without machine paths.
 */
export async function assembleLocalWeb(output: string) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This carrier requires Windows x64.')
  const head = revision()
  const build = readClientBuildRecord(root)
  const packages = localWebPackages(root)
  const carrier = packages.get('node_modules/@deepseek-ai/dsh')
  if (!carrier) throw new Error('The public PCS carrier is missing.')
  const bin = z.object({ pcs: z.string() }).parse(carrier.meta.bin).pcs
  const release = carrier.meta.version
  if (build.environment.DSH_CLIENT_COMMIT_HASH !== head.slice(0, 7) || build.environment.DSH_CLIENT_VERSION !== release) {
    throw new Error('The current browser build and runtime revision do not match.')
  }
  const runtime = realpathSync.native(join(root, 'node_modules/node'))
  const node = z.object({ name: z.literal('node'), version: z.string() })
    .parse(JSON.parse(readFileSync(join(runtime, 'package.json'), 'utf8')))
  if ('v' + node.version !== process.version || await digest(join(runtime, 'node.exe')) !== await digest(process.execPath)) {
    throw new Error('Use the same installed Node distribution as the build.')
  }

  const target = destination(output)
  mkdirSync(target)
  const known = new Set<string>()
  const entries: Entry[] = []
  const directory = (file: string) => {
    if (isAbsolute(file) || file.split('/').some(part => !part || /[:\\]|[. ]$/u.test(part)) || known.has(file.toLowerCase())) {
      throw new Error('Unsafe or duplicate package path.')
    }
    known.add(file.toLowerCase())
    const path = join(target, file)
    mkdirSync(dirname(path), { recursive: true })
    return path
  }
  const copy = async (from: string, file: string) => {
    const source = lstatSync(from)
    if (!source.isFile()) throw new Error('A required package file is missing or linked.')
    const path = directory(file)
    await copyFile(from, path, constants.COPYFILE_EXCL)
    entries.push({ file, bytes: source.size, sha256: await digest(path) })
  }
  await copy(join(runtime, 'node.exe'), 'runtime/node.exe')
  await copy(join(runtime, 'LICENSE'), 'runtime/LICENSE')
  for (const source of materials) {
    const file = source.replace(/^delivery\/windows\//u, '').replace(/^\.ome\/evidence\/REL-001\/sample\//u, 'sample/')
    await copy(join(root, source), file)
  }

  const inventory = []
  for (const [path, item] of packages) {
    const files = runtimeFiles(item)
    const notices = files.filter(file => carriesNotice(item, file))
    if (item.meta.name.startsWith('@deepseek-ai/libreoffice-kit-')
      && (!notices.length || !files.some(file => file.startsWith('sources/')))) {
      throw new Error('Missing Office materials for ' + item.meta.name)
    }
    for (const file of files) await copy(join(item.location, file), path + '/' + file)
    const { name, version, license } = item.meta
    const extra = !item.local && !notices.length ? noticeSupplement(item.meta) : undefined
    const noticePath = 'licenses/PCS-NOTICE.txt'
    if (extra) {
      const targetFile = path + '/' + noticePath
      await copy(extra.path, targetFile)
      verifyNotice(extra, readFileSync(join(target, targetFile)))
      // A conflicting upstream declaration remains on the manual review list even with both texts present.
      if (!extra.review) notices.push(noticePath)
    }
    const inherited = item.local && !notices.length
      ? item.location.startsWith(join(root, 'native') + sep) ? 'native/system/LICENSE' : 'LICENSE'
      : undefined
    inventory.push({
      name, version, path, declaredLicense: typeof license === 'string' ? license : null, notices,
      ...(extra && { supplementalNotice: { file: noticePath, reference: extra.reference, sha256: extra.sha256, review: extra.review } }),
      ...(inherited && { inherited }), needsNoticeReview: !notices.length && !inherited,
    })
  }
  const entry = 'node_modules/@deepseek-ai/dsh/' + bin
  if (!known.has(entry.toLowerCase()) || !known.has('node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html')) {
    throw new Error('Missing the PCS launcher or Web interface.')
  }
  const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
  const packagesPath = directory('packages.json')
  await writeFile(packagesPath, json(inventory), { flag: 'wx' })
  entries.push({ file: 'packages.json', bytes: lstatSync(packagesPath).size, sha256: await digest(packagesPath) })
  const reviewPath = directory('notice-review.json')
  const pending = inventory.filter(row => row.needsNoticeReview).map(({ name, version, path, declaredLicense }) =>
    ({ name, version, path, declaredLicense }))
  await writeFile(reviewPath, json(pending), { flag: 'wx' })
  entries.push({ file: 'notice-review.json', bytes: lstatSync(reviewPath).size, sha256: await digest(reviewPath) })
  const launcher = localLauncher(bin)
  entries.push({ file: 'pcs.cmd', bytes: Buffer.byteLength(launcher), sha256: createHash('sha256').update(launcher).digest('hex') })
  entries.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0)
  const releaseInfo = {
    format: 'pcs.windows-web', version: 1, release, revision: head, platform: 'win32', architecture: 'x64', node: node.version,
    browser: build.artifacts.sha256, lock: await digest(join(root, 'pnpm-lock.yaml')),
    reviewRequired: pending.length, files: entries.length,
    bytes: entries.reduce((total, item) => total + item.bytes, 0),
    digest: createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
  }
  if (revision() !== head || readClientBuildRecord(root).artifacts.sha256 !== releaseInfo.browser) {
    throw new Error('Source or browser artifacts changed while assembling the carrier.')
  }
  await writeFile(directory('release.json'), json({ ...releaseInfo, entries }), { flag: 'wx' })
  await writeFile(directory('pcs.cmd'), launcher, { flag: 'wx' })
  return releaseInfo
}

if (import.meta.main) {
  const output = process.argv[2]
  if (!output || process.argv.length !== 3) throw new Error('Expected one new local output directory.')
  console.log(JSON.stringify(await assembleLocalWeb(output)))
}
