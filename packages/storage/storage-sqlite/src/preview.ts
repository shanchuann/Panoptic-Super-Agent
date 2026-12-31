/** Read a closed, caller-verified SQLite unit without opening the writable storage backend. */
import { lstatSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { UNIT_NAME_RE } from '@deepseek-ai/dsh-storage'
import { recordTableName, STORAGE_SQLITE_SCHEMA_VERSION } from './schema.ts'

function invalid(): never {
  throw new Error('Incompatible SQLite snapshot')
}

/**
 * Inspect an immutable backup. The primary table is required. Registered extensions may be absent in older snapshots.
 * @param path - Caller-verified regular database file, without WAL, SHM or rollback journal.
 * @param unit - Expected version, required table and ordered visitors for known extensions. Other tables are rejected.
 * @param visit - Consumer of primary records, invoked before extension visitors.
 */
export function previewSqliteUnit(path: string, unit: {
  name: string
  version: number
  table: string
  related?: readonly { table: string; visit: (key: string, value: unknown) => void }[]
}, visit: (key: string, value: unknown) => void): void {
  if (!UNIT_NAME_RE.test(unit.name) || !UNIT_NAME_RE.test(unit.table)) invalid()
  const actual = realpathSync.native(path)
  const entry = lstatSync(path)
  if (!entry.isFile() || entry.nlink !== 1 || actual !== path) invalid()
  const source = pathToFileURL(actual)
  source.search = 'mode=ro&immutable=1'
  const db = new DatabaseSync(source.href, { readOnly: true, allowExtension: false })
  try {
    const opened = db.location()
    if (!opened || realpathSync.native(opened) !== actual) invalid()
    db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY')
    if (db.prepare('PRAGMA user_version').get()?.user_version !== STORAGE_SQLITE_SCHEMA_VERSION) invalid()
    const physical = recordTableName(unit.name, unit.table)
    const expected = new Set(['units', 'unit_globals', physical])
    const readers = new Map([[physical, visit]])
    for (const related of unit.related ?? []) {
      if (!UNIT_NAME_RE.test(related.table)) invalid()
      const name = recordTableName(unit.name, related.table)
      if (readers.has(name)) invalid()
      readers.set(name, related.visit)
    }
    const present = new Set<string>()
    for (const { name, type } of db.prepare("SELECT name, type FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'").iterate()) {
      if (type !== 'table' || typeof name !== 'string' || present.has(name)) invalid()
      if (!expected.delete(name) && !readers.has(name)) invalid()
      const fields = db.prepare('SELECT name, type, pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid').all(name)
      const key = name === 'units' ? 'name' : name === 'unit_globals' ? 'unit' : 'key'
      if (fields.length !== 2 || fields[0]?.name !== key || fields[0].type !== 'TEXT' || fields[0].pk !== 1
        || fields[1]?.name !== (name === 'units' ? 'version' : 'value')
        || fields[1].type !== (name === 'units' ? 'INTEGER' : 'TEXT') || fields[1].pk !== 0
        || fields.some(field => field.hidden !== 0)) invalid()
      present.add(name)
    }
    if (expected.size || db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') invalid()
    const rows = db.prepare('SELECT name, version FROM units LIMIT 2').all()
    if (rows.length !== 1 || rows[0]?.name !== unit.name || rows[0].version !== unit.version
      || db.prepare('SELECT 1 FROM unit_globals LIMIT 1').get()) invalid()
    for (const [name, read] of readers) {
      if (!present.has(name)) continue
      const seen = new Set<string>()
      for (const { key, value } of db.prepare('SELECT key, value FROM "' + name + '"').iterate()) {
        if (typeof key !== 'string' || !key || seen.has(key) || typeof value !== 'string') invalid()
        seen.add(key)
        read(key, JSON.parse(value))
      }
    }
  } finally {
    db.close()
  }
}
