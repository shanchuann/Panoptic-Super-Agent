/** Reject one ambiguous origin label from maintained tracked files. */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { historicalSchemaRegion } from './historical-schema-region.ts'

const root = resolve(import.meta.dirname, '..')
const blockedTerm = 'prove' + 'nance'
const excludedPrefixes = ['vendor/', '.agents/notes/archived/'] as const

// These four original reports quote the old checker's own diagnostic verbatim.
const historical = new Map([
  ['.ome/evidence/C-002c/m3-doc-sync-retry.txt', { line: 174, sha256: '6f271114cd0fab6ba3151616697d7f079111e84d88fd127f5526f1ea52026b44' }],
  ['.ome/evidence/C-002c/m4-doc-sync-final.txt', { line: 161, sha256: 'd7d930fc68ca1e0672ffe8e9fb60cb55f4d13b47122c42f87c7014acfc28a393' }],
  ['.ome/evidence/C-002c/m4-doc-sync-retry-2.txt', { line: 143, sha256: '044fe3705961a47327e747d3b352b104457d679fd49db4a9fc93ed3c3dc563c4' }],
  ['.ome/evidence/U-004/logs/09-doc-sync.txt', { line: 244, sha256: 'ac4d4604cd62b632016b7c3802c44b6a1b03043c8d902e132414605a04e6407a' }],
])
const previousWarning = `verify-concrete-terms: ${blockedTerm} is forbidden; name the exact source, field, identity, or evidence:`

function historicalLine(file: string, source: string): number | undefined {
  const entry = historical.get(file)
  if (entry && createHash('sha256').update(source).digest('hex') === entry.sha256
    && source.split('\n')[entry.line - 1] === previousWarning) return entry.line
  return undefined
}

/**
 * Reject missing or edited reports even when the change removed the quoted diagnostic.
 * @param read - Read a tracked file without following links, or return undefined when absent.
 */
export function checkHistoricalTermReports(read: (file: string) => string | undefined): void {
  for (const file of historical.keys()) {
    const source = read(file)
    if (source === undefined || historicalLine(file, source) === undefined) {
      throw new Error('verify-concrete-terms: historical report missing or changed: ' + file)
    }
  }
}

/** One blocked term occurrence in a tracked path or text line. */
export interface ConcreteTermViolation {
  /** Repository-relative tracked path. */
  file: string
  /** One-based source line, or null when the path contains the term. */
  line: number | null
}

function isExcluded(file: string): boolean {
  return excludedPrefixes.some(prefix => file.startsWith(prefix))
    // Release snapshots retain the identifiers present in their pinned source;
    // historical-format pairing records key sections by those identifiers' headings.
    || /^docs\/persistence-changes\/releases\/dsh-v\d+\.\d+\.\d+-(?:alpha|rc)\.\d+\.schema\.json$/u.test(file)
    || /^docs\/persistence-changes\/historical-formats\/v(?:0|[1-9]\d*)\.(?:schema\.json|i18n\.yaml)$/u.test(file)
}

function containsBlockedTerm(value: string): boolean {
  return value.normalize('NFKC').toLowerCase().includes(blockedTerm)
}

/**
 * Find the blocked term in one maintained tracked file.
 * @param file - repository-relative tracked path.
 * @param source - text contents or symlink target.
 * @returns Violations in maintained text, excluding checked historical schema regions and exact archived checker messages.
 */
export function findConcreteTermViolations(file: string, source: string): ConcreteTermViolation[] {
  if (isExcluded(file)) return []
  const violations: ConcreteTermViolation[] = []
  if (containsBlockedTerm(file)) violations.push({ file, line: null })
  const lines = source.split(/\r?\n/u)
  const schemaRegion = historicalSchemaRegion(file, source)
  const captured = historicalLine(file, source)
  for (const [index, line] of lines.entries()) {
    if (index + 1 === captured) continue
    if (schemaRegion !== undefined && index >= schemaRegion[0] && index < schemaRegion[1]) continue
    if (containsBlockedTerm(line)) violations.push({ file, line: index + 1 })
  }
  return violations
}

function trackedFiles(repoRoot: string): string[] {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .split('\0')
    .filter(file => file !== '')
  if (!files.includes('AGENTS.md')
    || !files.some(file => file.startsWith('packages/'))
    || !files.some(file => file.startsWith('docs/'))
    || !files.some(file => file.startsWith('vendor/'))
    || !files.some(file => file.startsWith('.agents/notes/archived/'))) {
    throw new Error('verify-concrete-terms: tracked-file discovery omitted a required repository area')
  }
  return files
}

/**
 * Read one tracked file without following a symlink to its target.
 * @param repoRoot - Repository root containing the tracked path.
 * @param file - Repository-relative tracked path.
 * @returns File text, the symlink target, or undefined when the path is absent or not a file.
 */
export function readTrackedSource(repoRoot: string, file: string): string | undefined {
  const path = resolve(repoRoot, file)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) return undefined
  if (stat.isSymbolicLink()) return readlinkSync(path)
  return stat.isFile() ? readFileSync(path, 'utf8') : undefined
}

function scanRepository(repoRoot: string): ConcreteTermViolation[] {
  const violations: ConcreteTermViolation[] = []
  const files = trackedFiles(repoRoot)
  checkHistoricalTermReports(file => files.includes(file) ? readTrackedSource(repoRoot, file) : undefined)
  for (const file of files) {
    const source = readTrackedSource(repoRoot, file)
    if (source === undefined) continue
    violations.push(...findConcreteTermViolations(file, source))
  }
  return violations
}

const invokedPath = process.argv[1]
const isMain = invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href
if (isMain) {
  const violations = scanRepository(root)
  if (violations.length === 0) {
    console.log('verify-concrete-terms: maintained text and historical reports checked.')
  } else {
    console.error('verify-concrete-terms: replace the ambiguous origin label with the exact source, field, identity or evidence.')
    for (const violation of violations) {
      console.error(violation.line === null
        ? `  ${violation.file} (path)`
        : `  ${violation.file}:${String(violation.line)}`)
    }
    process.exitCode = 1
  }
}
