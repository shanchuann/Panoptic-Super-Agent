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
/** Durable identity of one review or reinforcement record. */
export type MemoryReviewId = Branded<'MemoryReviewId'>
/** Durable identity of one consolidation suggestion. */
export type MemorySuggestionId = Branded<'MemorySuggestionId'>
/** Durable identity of one explicit cross-project share. */
export type MemoryShareId = Branded<'MemoryShareId'>
/** Durable identity of one content-free shadow observation. */
export type MemoryObservationId = Branded<'MemoryObservationId'>
/** Durable identity grouping one consolidation run. */
export type MemoryConsolidationRunId = Branded<'MemoryConsolidationRunId'>

/** Memory kinds recognized by the configurable weight policy. */
export const MEMORY_KINDS = [
  'fact', 'preference', 'constraint', 'decision', 'procedure',
  'anti_pattern', 'intention', 'entity', 'event', 'scratch',
] as const
/** A memory kind selects its default importance and lifetime. */
export type MemoryKind = typeof MEMORY_KINDS[number]
/** Sources recognized by the weight policy and the stored record. */
export const MEMORY_SOURCES = [
  'user_explicit', 'user_implicit', 'tool_observed', 'system', 'external_doc', 'agent_inferred',
] as const
/** A source distinguishes owner statements from inferred or observed content. */
export type MemorySource = typeof MEMORY_SOURCES[number]
/** Stability classes control decay and optional time-to-live. */
export const MEMORY_STABILITIES = ['permanent', 'durable', 'ephemeral'] as const
/** Stability determines whether a fact decays and how long it survives. */
export type MemoryStability = typeof MEMORY_STABILITIES[number]
/** Events that may strengthen a fact. */
export const REINFORCEMENT_REASONS = ['task_passed', 'artifact_accepted', 'user_confirmed'] as const
/** Reasons accepted by explicit reinforcement. */
export type ReinforcementReason = typeof REINFORCEMENT_REASONS[number]
/** Outcomes accepted when the owner records a review. */
export const REVIEW_OUTCOMES = ['kept', 'reinforced'] as const
/** What the owner decided during a scheduled review. */
export type ReviewOutcome = typeof REVIEW_OUTCOMES[number]
/** Status of a persisted consolidation suggestion. */
export const SUGGESTION_STATUSES = ['pending', 'applied', 'rolled_back'] as const
/** Lifecycle status of a consolidation suggestion. */
export type SuggestionStatus = typeof SUGGESTION_STATUSES[number]
/** Reason recorded for an archive suggestion. */
export const ARCHIVE_REASONS = ['below-archive-threshold', 'expired'] as const
/** Why a fact was proposed for archival. */
export type ArchiveReason = typeof ARCHIVE_REASONS[number]

const session = z.string().min(1).transform(value => brandString<SessionId>(value))
const project = z.string().min(1).transform(value => brandString<WorkspaceId>(value))
const id = z.uuid().transform(value => brandString<MemoryId>(value))
const evidenceId = z.uuid().transform(value => brandString<EvidenceId>(value))
const reviewId = z.uuid().transform(value => brandString<MemoryReviewId>(value))
const suggestionId = z.uuid().transform(value => brandString<MemorySuggestionId>(value))
const shareId = z.uuid().transform(value => brandString<MemoryShareId>(value))
const observationId = z.uuid().transform(value => brandString<MemoryObservationId>(value))
const runId = z.uuid().transform(value => brandString<MemoryConsolidationRunId>(value))
const memoryKind = z.enum(MEMORY_KINDS)
const memorySource = z.enum(MEMORY_SOURCES)
const memoryStability = z.enum(MEMORY_STABILITIES)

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
  kind: memoryKind,
  quote: excerpt,
  source: memorySource.optional(),
  stability: memoryStability.optional(),
  confidence: z.number().min(0).max(1).optional(),
})

/** A confirmed fact and the durable location of its source. */
export type MemoryInput = z.infer<typeof memoryInput> & { session: SessionId; seq: number }

const evidence = z.strictObject({
  evidence_id: evidenceId, session, seq, quote: excerpt,
})
const identity = { project, id, at: seq }
const content = {
  summary: excerpt, kind: memoryKind, source: memorySource, pinned: z.boolean(), evidence,
  stability: memoryStability.optional(), confidence: z.number().min(0).max(1).optional(),
  uses: z.int().nonnegative().optional(), lastUsedAt: seq.optional(), lastReviewedAt: seq.optional(),
  mergedFrom: z.array(id).optional(),
}
const fact = z.strictObject({
  ...identity, ...content, state: z.literal('active'),
})
const archived = z.strictObject({
  ...identity, ...content, state: z.literal('archived'),
  archivedAt: seq, archivedBy: suggestionId.optional(), mergedInto: id.optional(),
})
const forgotten = z.strictObject({ ...identity, state: z.literal('forgotten') })
const record = z.discriminatedUnion('state', [fact, archived, forgotten])

/** A fact and source are replaced by a content-free receipt in one durable write. */
export type MemoryRecord = z.infer<typeof record>
/** Active records include one owner-approved excerpt. */
export type MemoryFact = z.infer<typeof fact>
/** Archived records retain their content and evidence for explicit recovery. */
export type MemoryArchivedFact = z.infer<typeof archived>
/** A share annotation attached to a hit read from another project. */
export interface MemoryOrigin {
  /** Project that owns the shared fact. */
  readonly project: WorkspaceId
  /** Original fact identity in the owning project. */
  readonly fact: MemoryId
  /** Share record authorizing this read. */
  readonly share: MemoryShareId
  /** When the owner created the share. */
  readonly sharedAt: number
}
/** Portable project-history projection accepted by the legacy strict history schema. */
export interface LegacyMemoryFact {
  /** Fact identity. */
  readonly id: MemoryId
  /** Owning project. */
  readonly project: WorkspaceId
  /** Creation time. */
  readonly at: number
  /** Portable records are always active. */
  readonly state: 'active'
  /** Nearest portable kind for extended memory kinds. */
  readonly kind: 'fact' | 'preference' | 'constraint' | 'decision' | 'procedure'
  /** Approved summary. */
  readonly summary: string
  /** Pinned priority. */
  readonly pinned: boolean
  /** Portable history records owner-confirmed facts. */
  readonly source: 'user_explicit'
  /** Approved source excerpt and event position. */
  readonly evidence: MemoryFact['evidence']
}
/** The only fields visible to a recall consumer. */
export type MemoryHit = Pick<MemoryFact, 'id' | 'kind' | 'summary' | 'pinned' | 'at'> & {
  evidence_id: EvidenceId
  handle: Pick<MemoryFact['evidence'], 'session' | 'seq'>
  /** Present only when the hit came from an explicit share into this project. */
  origin?: MemoryOrigin
}

const review = z.strictObject({
  id: reviewId, project, fact: id, at: seq, actor: session,
  action: z.enum(['review', 'reinforce']),
  outcome: z.enum(REVIEW_OUTCOMES),
  reason: z.enum(REINFORCEMENT_REASONS).optional(),
  uses: z.int().nonnegative(),
  strengthDays: z.number().positive(),
  weight: z.number().min(0).max(1),
})

/** One content-free review or reinforcement event for a fact. */
export type MemoryReviewRecord = z.infer<typeof review>

const suggestionBase = {
  id: suggestionId, run: runId, project, at: seq,
  status: z.enum(SUGGESTION_STATUSES),
  appliedAt: seq.optional(), rolledBackAt: seq.optional(),
}
const mergeSuggestion = z.strictObject({
  ...suggestionBase, kind: z.literal('merge'), reason: z.literal('duplicate-summary'),
  primary: id, duplicates: z.array(id).min(1),
})
const archiveSuggestion = z.strictObject({
  ...suggestionBase, kind: z.literal('archive'), reason: z.enum(ARCHIVE_REASONS), fact: id,
})
const suggestion = z.discriminatedUnion('kind', [mergeSuggestion, archiveSuggestion])

/** A persisted merge or archive suggestion for owner review and rollback. */
export type MemorySuggestionRecord = z.infer<typeof suggestion>

const share = z.strictObject({
  id: shareId, sourceProject: project, targetProject: project, fact: id, sharedBy: session, at: seq,
})

/** One explicit owner-authorized share of a fact into another project. */
export type MemoryShareRecord = z.infer<typeof share>

// Shadow observations retain candidate identities and sizes only: never the query or excerpt.
const shadowObservation = z.strictObject({
  id: observationId, project, session, at: seq,
  window: z.int().nonnegative(), bytes: z.int().nonnegative(), facts: z.array(id).max(32),
})

const shadowComparison = z.strictObject({
  id: observationId, project, policy: z.string().regex(/^[a-f0-9]{64}$/u),
  selections: z.array(z.strictObject({
    threshold: z.number().min(0).max(1), bytes: z.int().nonnegative(), count: z.int().min(0).max(32),
  }).refine(row => (row.count === 0) === (row.bytes === 0))).min(1).max(3),
}).refine(row => row.selections.every((entry, index) => index === 0 || entry.threshold > (row.selections[index - 1]?.threshold ?? 1)))

/** Sampled alternatives contain only counts from the same recall and policy revision. */
export type ShadowComparison = z.infer<typeof shadowComparison>

/** One content-free record of the context that would have been injected by a shadow run. */
export type MemoryShadowObservation = z.infer<typeof shadowObservation>

/**
 * Apply today's disclosure rules without changing the durable decoder for previously valid records.
 * @param fact - A stored, explicitly confirmed fact or archived fact.
 * @returns Whether the fact and its source can be presented together.
 */
export function visibleFact(fact: Pick<MemoryFact, 'summary' | 'evidence'>): boolean {
  return displayableArtifact('memory.txt', fact.summary) && displayableArtifact('memory.txt', fact.evidence.quote)
}

/** Independent version stamp, outside the Session event vocabulary. */
export const memoryDomain = defineDomain({
  name: 'memory',
  version: 1,
  tables: {
    facts: domainTable<MemoryId, MemoryRecord>(record),
    reviews: domainTable<MemoryReviewId, MemoryReviewRecord>(review),
    suggestions: domainTable<MemorySuggestionId, MemorySuggestionRecord>(suggestion),
    shares: domainTable<MemoryShareId, MemoryShareRecord>(share),
    observations: domainTable<MemoryObservationId, MemoryShadowObservation>(shadowObservation),
    comparisons: domainTable<MemoryObservationId, ShadowComparison>(shadowComparison),
  },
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

/**
 * Parse a review event at its durable write boundary.
 * @param value - Untrusted review candidate.
 * @returns The validated review record.
 */
export function validateReview(value: MemoryReviewRecord): MemoryReviewRecord {
  const parsed = review.safeParse(value)
  if (!parsed.success) throw new MemoryError('invalid-input')
  return parsed.data
}

/**
 * Parse a consolidation suggestion at its durable write boundary.
 * @param value - Untrusted suggestion candidate.
 * @returns The validated suggestion record.
 */
export function validateSuggestion(value: MemorySuggestionRecord): MemorySuggestionRecord {
  const parsed = suggestion.safeParse(value)
  if (!parsed.success) throw new MemoryError('invalid-input')
  return parsed.data
}

/**
 * Parse a share record at its durable write boundary.
 * @param value - Untrusted share candidate.
 * @returns The validated share record.
 */
export function validateShare(value: MemoryShareRecord): MemoryShareRecord {
  const parsed = share.safeParse(value)
  if (!parsed.success) throw new MemoryError('invalid-input')
  return parsed.data
}

/**
 * Parse a shadow observation at its durable write boundary.
 * @param value - Untrusted observation candidate.
 * @returns The validated observation record.
 */
export function validateShadowObservation(value: MemoryShadowObservation): MemoryShadowObservation {
  const parsed = shadowObservation.safeParse(value)
  if (!parsed.success) throw new MemoryError('invalid-input')
  return parsed.data
}

/** Failure codes never carry prompts, excerpts or queries. */
export class MemoryError extends Error {
  /** @param reason - Stable failure used by the Host. */
  constructor(readonly reason: 'disabled' | 'project-unavailable' | 'invalid-input' | 'missing' | 'invalid-record' | 'busy' | 'closed' | 'sensitive' | 'conflict' | 'feature-disabled') {
    super('Project memory: ' + reason)
    this.name = 'MemoryError'
  }
}
