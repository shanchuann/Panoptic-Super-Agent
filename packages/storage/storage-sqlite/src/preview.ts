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
 * Inspect one complete, single-table domain in an immutable backup. Do not use a live database.
 * @param path - Caller-verified regular database file, without WAL, SHM or rollback journal.
 * @param unit - Expected domain name, schema version and only record table.
 * @param visit - Synchronous consumer that validates each record against the domain schema.
 */
export function previewSqliteUnit(path: string, unit: { name: string; version: number; table: string },
  visit: (key: string, value: unknown) => void): void {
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
    for (const { name, type } of db.prepare("SELECT name, type FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").iterate()) {
      if (type !== 'table' || typeof name !== 'string' || !expected.delete(name)) invalid()
    }
    if (expected.size || db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') invalid()
    const rows = db.prepare('SELECT name, version FROM units LIMIT 2').all()
    if (rows.length !== 1 || rows[0]?.name !== unit.name || rows[0].version !== unit.version
      || db.prepare('SELECT 1 FROM unit_globals LIMIT 1').get()) invalid()
    for (const { key, value } of db.prepare('SELECT key, value FROM "' + physical + '"').iterate()) {
      if (typeof key !== 'string' || typeof value !== 'string') invalid()
      visit(key, JSON.parse(value))
    }
  } finally {
    db.close()
  }
}
