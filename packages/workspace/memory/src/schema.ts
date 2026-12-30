/** Durable project memories. The stored quote survives Session compaction. */

import { z } from 'zod'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { displayableArtifact, type WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** Stable L2 identity, scoped by the owning project. */
export type MemoryId = Branded<'MemoryId'>
/** L0 identity for an approved source excerpt. */
export type EvidenceId = Branded<'MemoryEvidenceId'>

const session = z.string().min(1).transform(value => brandString<SessionId>(value))
const project = z.string().min(1).transform(value => brandString<WorkspaceId>(value))
const id = z.uuid().transform(value => brandString<MemoryId>(value))
const evidenceId = z.uuid().transform(value => brandString<EvidenceId>(value))

const sensitive = [
  /\b(?:api[ _-]?key|password|token|secret|authorization|cookie|passphrase)\b\s*[:=]/iu,
  /-----BEGIN [A-Z ]*PRIVATE KEY|(?:^|\s)bearer\s+\S+/iu,
  /\b(?:sk[-_]|gh[pousr]_|github_pat_|AKIA)[a-z0-9_-]{8,}/iu,
  /(?:密码|密钥|口令|令牌)\s*(?:是|为|[：:=])|:\/\/[^/\s:@]+:[^/\s@]+@/u,
]
const excerpt = z.string().trim().min(1).max(512).refine(text => !sensitive.some(pattern => pattern.test(text.normalize('NFKC'))))
const seq = z.int().nonnegative()

/** Validate the owner's selected fact and its exact supporting words before confirmation. */
export const memoryInput = z.strictObject({
  summary: excerpt,
  kind: z.enum(['fact', 'preference', 'constraint', 'decision', 'procedure']),
  quote: excerpt,
})

/** A confirmed fact and the durable location of its source. */
export type MemoryInput = z.infer<typeof memoryInput> & { session: SessionId; seq: number }

const evidence = z.strictObject({
  evidence_id: evidenceId, session, seq, quote: excerpt,
})
const identity = { project, id, at: seq }
const fact = z.strictObject({
  ...identity, state: z.literal('active'), summary: excerpt, kind: memoryInput.shape.kind,
  source: z.literal('user_explicit'), pinned: z.boolean(), evidence,
})
const record = z.discriminatedUnion('state', [
  fact, z.strictObject({ ...identity, state: z.literal('forgotten') }),
])

/** A fact and source are replaced by a content-free receipt in one durable write. */
export type MemoryRecord = z.infer<typeof record>
/** Active records include one owner-approved excerpt. */
export type MemoryFact = z.infer<typeof fact>
/** The only fields visible to a recall consumer. */
export type MemoryHit = Pick<MemoryFact, 'id' | 'kind' | 'summary' | 'pinned' | 'at'> & {
  evidence_id: EvidenceId
  handle: Pick<MemoryFact['evidence'], 'session' | 'seq'>
}

/**
 * Apply today's disclosure rules without changing the durable decoder for previously valid records.
 * @param fact - A stored, explicitly confirmed fact.
 * @returns Whether the fact and its source can be presented together.
 */
export function visibleFact(fact: MemoryFact): boolean {
  return displayableArtifact('memory.txt', fact.summary) && displayableArtifact('memory.txt', fact.evidence.quote)
}

/** Independent version stamp, outside the Session event vocabulary. */
export const memoryDomain = defineDomain({
  name: 'memory',
  version: 1,
  tables: { facts: domainTable<MemoryId, MemoryRecord>(record) },
})

/** Parse the complete record at the write boundary, excluding invalid text from errors.
 * @param value - Untrusted write candidate.
 * @returns A detached and validated project record.
 */
export function validateRecord(value: MemoryRecord): MemoryRecord {
  const parsed = record.safeParse(value)
  if (!parsed.success) throw new MemoryError('invalid-input')
  return parsed.data
}

/** Failure codes never carry prompts, excerpts or queries. */
export class MemoryError extends Error {
  /** @param reason - Stable failure used by the Host. */
  constructor(readonly reason: 'disabled' | 'project-unavailable' | 'invalid-input' | 'missing' | 'invalid-record' | 'busy' | 'closed' | 'sensitive') {
    super('Project memory: ' + reason)
    this.name = 'MemoryError'
  }
}
