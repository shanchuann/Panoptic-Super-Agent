/** Offline compatibility preview for the selected JSONL generations of a verified backup. */

import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SESSION_FORMAT_VERSION, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { createSessionFormatCatalogWithChildren, sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog'
import { validateStoredEvents } from '@deepseek-ai/dsh-session-persistence'
import { prepareCatalogFacts } from './catalog-migration.ts'
import {
  assertNoRetiredHeaderFields, assertZstdHeaderFrame, currentHeader, generationLogPath, parseGenerationLogFilename,
  type JsonlCompression,
} from './format.ts'
import { readDecodedJsonlSource, readStableJsonlFile } from './generation.ts'
import { decompressZstdFrame, scanZstdFrames } from './zstd.ts'

interface Source {
  path: string
  version: number
  compression: JsonlCompression
}

function select(root: string, files: readonly string[]) {
  const selected = new Map<string, Source>()
  let encoding: JsonlCompression | undefined
  for (const file of files) {
    const [project, session, name, ...extra] = file.split('/')
    if (!project || !session || !name || extra.length ||
      [project, session, name].some(segment => /[\\:\0]|[. ]$/u.test(segment))) {
      throw new Error('Invalid Session backup path')
    }
    const compression = name.endsWith('.zstd') ? 'zstd' : 'none'
    if (encoding && compression !== encoding) throw new Error('Mixed Session storage encodings')
    encoding = compression
    const version = parseGenerationLogFilename(name, compression)
    if (version === undefined) throw new Error('Invalid Session generation name')
    const directory = join(root, project, session)
    const previous = selected.get(directory)
    if (previous === undefined || previous.version < version) {
      selected.set(directory, { path: join(directory, name), version, compression })
    }
  }
  return { selected, compression: encoding }
}

async function readHeader(root: string, source: Source, signal: AbortSignal) {
  const { path, compression, version } = source
  if (await realpath(path) !== path) throw new Error('Linked Session backup path')
  const { bytes } = await readStableJsonlFile(path, signal)
  let line: Buffer
  if (compression === 'zstd') {
    const { frames, tornStart } = scanZstdFrames(bytes)
    const first = frames[0]
    if (!first || tornStart !== undefined) throw new Error('Incomplete Zstandard Session generation')
    line = await decompressZstdFrame(bytes.subarray(first.start, first.end))
    assertZstdHeaderFrame(line)
  } else {
    if (bytes.at(-1) !== 0x0A) throw new Error('Incomplete Session generation')
    line = bytes.subarray(0, bytes.indexOf(0x0A))
  }
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line))
  assertNoRetiredHeaderFields(raw)
  const result = sessionFormatCatalog.readHeader(raw)
  if (result.status === 'unsupported' || result.status === 'malformed' || result.storedVersion !== version) {
    throw new Error('Incompatible Session header')
  }
  const header = currentHeader(result.header)
  if (generationLogPath(root, header.cwd, header.id, version, compression) !== path) {
    throw new Error('Misplaced Session generation')
  }
  return header
}

interface UpgradePreview {
  format: number
  compression?: JsonlCompression
  current: number
  migrate: number
  unsupported: number
  unreadable: number
  predecessors: number
}

/**
 * Decode the newest generation of each Session through the installed migration chain without publishing.
 * The caller supplies a verified, closed snapshot and rechecks its content digest before reporting success.
 * @param directory - absolute Session root inside the backup.
 * @param files - canonical generation names relative to that root, with slash separators.
 * @param signal - cancellation forwarded through the reads and migration work.
 * @param inspect - Optional synchronous observer of each fully validated generation before it is released.
 * @returns Generation counts and the stored encoding when logs exist. Unreadable sources never select an older generation.
 */
export async function previewSessionUpgrade(directory: string, files: readonly string[], signal = new AbortController().signal,
  inspect?: (header: SessionHeader, events: readonly SessionEvent[]) => void): Promise<UpgradePreview> {
  const root = resolve(directory)
  const { selected, compression: storedCompression } = select(root, files)
  const summary = {
    ...(storedCompression && { compression: storedCompression }),
    format: SESSION_FORMAT_VERSION, current: 0, migrate: 0, unsupported: 0, unreadable: 0,
    predecessors: files.length - selected.size,
  }
  const sources: (Source & { header: SessionHeader })[] = []
  const ids = new Set<string>()
  for (const source of selected.values()) {
    signal.throwIfAborted()
    if (source.version > SESSION_FORMAT_VERSION) {
      summary.unsupported++
      continue
    }
    try {
      const header = await readHeader(root, source, signal)
      if (ids.has(header.id)) throw new Error('Duplicate Session identity')
      ids.add(header.id)
      sources.push({ ...source, header })
    } catch (_error) {
      signal.throwIfAborted()
      // Preserve partial counts without returning content, identifiers or local paths.
      summary.unreadable++
    }
  }
  for (const { path, version, header, compression } of sources) {
    signal.throwIfAborted()
    try {
      const children = version === SESSION_FORMAT_VERSION ? [] : sources.filter(
        entry => entry.header.origin === 'subagent' && entry.header.parentSession === header.id,
      )
      const related = await prepareCatalogFacts(header.id, children, compression, signal)
      if (related.failures.length) throw new Error('Unreadable historical child Session')
      // The migration needs an explicit empty child inventory for a parent without children.
      const catalog = version === SESSION_FORMAT_VERSION ? sessionFormatCatalog : createSessionFormatCatalogWithChildren(related.facts)
      const { artifact } = await readDecodedJsonlSource(path, version, compression, {
        createRestore: raw => catalog.createRestore(raw, { recovery: 'strict', validation: 'current' }),
      }, signal)
      const restored = currentHeader(artifact.header)
      if (header.id !== restored.id || header.cwd !== restored.cwd) throw new Error('Session identity changed')
      validateStoredEvents(restored, artifact.events as SessionEvent[], { kind: 'jsonl', path })
      await related.validate()
      inspect?.(restored, artifact.events as SessionEvent[])
      if (version === SESSION_FORMAT_VERSION) summary.current++
      else summary.migrate++
    } catch (_error) {
      signal.throwIfAborted()
      // A complete decode is mandatory, including child-assisted migrations.
      summary.unreadable++
    }
  }
  signal.throwIfAborted()
  return summary
}
