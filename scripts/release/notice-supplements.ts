/** Offline supplements for exact dependency releases that omit a standalone license file. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const directory = new URL('../../delivery/windows/licenses/', import.meta.url)
const schema = z.strictObject({
  name: z.string().min(1), version: z.string().min(1), license: z.enum(['MIT', 'ISC', 'Apache-2.0']),
  file: z.string().regex(/^[a-z0-9-]+(?:\.[0-9]+)?\.txt$/u), sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  reference: z.string().min(1), review: z.boolean(),
})
type Supplement = z.infer<typeof schema> & { path: string }
const entries = z.array(schema).nonempty().parse(JSON.parse(readFileSync(new URL('catalog.json', directory), 'utf8')))
const catalog = new Map<string, Supplement>()
for (const item of entries) {
  const key = item.name + '@' + item.version
  if (catalog.has(key)) throw new Error('Duplicate notice entry for ' + key)
  catalog.set(key, { ...item, path: fileURLToPath(new URL(item.file, directory)) })
}

/**
 * Resolve only a known dependency release with its original declaration.
 * @param meta - Manifest of the package being copied into the local carrier.
 * @returns The matching notice or undefined for versions still requiring review.
 */
export function noticeSupplement(meta: { name: string; version: string; license?: unknown }): Supplement | undefined {
  const key = meta.name + '@' + meta.version
  const record = catalog.get(key)
  if (record && meta.license !== record.license) throw new Error('Declared license mismatch for ' + key)
  return record
}

/**
 * Reject a changed text before admitting it to the package inventory.
 * @param record - Registered notice and digest for this dependency.
 * @param bytes - Bytes read from the local supplement.
 */
export function verifyNotice(record: Supplement, bytes: Uint8Array): void {
  if (createHash('sha256').update(bytes).digest('hex') !== record.sha256) {
    throw new Error('Notice digest mismatch for ' + record.name)
  }
}
