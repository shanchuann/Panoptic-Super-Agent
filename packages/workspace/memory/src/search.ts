/** Disposable project-scoped search index. Durable storage owns the source. */

import { DatabaseSync } from 'node:sqlite'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { visibleFact, type MemoryId, type MemoryRecord } from './schema.ts'

/** One ranked search candidate before the service applies weight and share rules. */
export interface MemoryIndexHit {
  /** Matching fact identity. */
  readonly id: MemoryId
  /** Whether the matched record is pinned. */
  readonly pinned: boolean
  /** FTS5 rank or zero for literal matches; lower values rank earlier. */
  readonly score: number
  /** Record timestamp used for recency tie-breaking. */
  readonly stamp: number
}

/** Rebuild from the validated facts on the first search after a write. */
export class MemoryIndex {
  private db: DatabaseSync | undefined
  private project: WorkspaceId | undefined

  /** Release all text immediately on mutation or service shutdown. */
  clear(): void {
    this.db?.close()
    this.db = undefined
    this.project = undefined
  }

  /**
   * Select candidates by project before ranking. Short queries use literal matching.
   * @param records - Current validated facts from the domain.
   * @param project - Workspace authorized by the Host.
   * @param query - Literal user text.
   * @param limit - Configured result bound; a negative value returns every candidate.
   * @returns Candidate identities in legacy display order.
   */
  search(records: Iterable<[MemoryId, MemoryRecord]>, project: WorkspaceId, query: string, limit: number): MemoryId[] {
    return this.searchRanked(records, project, query, limit).map(hit => hit.id)
  }

  /**
   * Return candidate identities with their raw search rank so callers can rerank by weight.
   * @param records - Current validated facts from the domain.
   * @param project - Workspace authorized by the Host.
   * @param query - Literal user text.
   * @param limit - Result bound; a negative value returns every candidate.
   * @returns Candidates in legacy display order with the fields needed for reranking.
   */
  searchRanked(records: Iterable<[MemoryId, MemoryRecord]>, project: WorkspaceId, query: string, limit: number): MemoryIndexHit[] {
    if (this.project !== project) this.clear()
    const db = this.db ??= this.rebuild(records, project)
    this.project = project
    const input = query.normalize('NFKC').toLowerCase().trim()
    const terms = Array.from(new Intl.Segmenter('und', { granularity: 'word' }).segment(input))
      .filter(part => part.isWordLike).map(part => part.segment)
    const words = [...new Set(terms)]
    const phrases = words.filter(term => Array.from(term).length >= 3)
    const short = words.filter(term => Array.from(term).length === 2 && /\p{Script=Han}/u.test(term))
    const match = phrases.map(value => '"' + value.replaceAll('"', '""') + '"').join(' OR ')
    const literals = short.length || match ? short : [input]
    const paths = []
    if (match) paths.push('SELECT id, pinned, stamp, rank AS score FROM facts WHERE facts MATCH ?')
    if (literals.length) {
      const clause = literals.map(() => 'instr(summary, ?) > 0').join(' OR ')
      paths.push('SELECT id, pinned, stamp, 0 AS score FROM facts WHERE ' + clause)
    }
    const bound = limit < 0 ? -1 : limit
    const rows = db.prepare('SELECT id, MAX(pinned) AS pinned, MIN(score) AS score, MAX(stamp) AS stamp FROM ('
      + paths.join(' UNION ALL ') + ') GROUP BY id ORDER BY pinned DESC, score, stamp DESC, id LIMIT ?')
      .all(...match ? [match] : [], ...literals, bound)
    return rows.map(row => ({
      id: brandString<MemoryId>(String(row.id)),
      pinned: Number(row.pinned) !== 0,
      score: Number(row.score),
      stamp: Number(row.stamp),
    }))
  }

  private rebuild(records: Iterable<[MemoryId, MemoryRecord]>, project: WorkspaceId): DatabaseSync {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec("CREATE VIRTUAL TABLE facts USING fts5(id UNINDEXED, summary, pinned UNINDEXED, stamp UNINDEXED, tokenize='trigram')")
      const insert = db.prepare('INSERT INTO facts VALUES (?, ?, ?, ?)')
      for (const [id, record] of records) {
        if (record.state === 'active' && record.project === project && visibleFact(record)) {
          insert.run(id, record.summary.normalize('NFKC').toLowerCase(), Number(record.pinned), record.at)
        }
      }
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }
}
