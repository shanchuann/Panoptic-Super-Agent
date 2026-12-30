/** Pure memory weight, decay, tier and review-schedule policy. */

import { z } from 'zod'
import {
  MEMORY_KINDS, MEMORY_SOURCES, MEMORY_STABILITIES,
  type MemoryFact, type MemoryKind, type MemorySource, type MemoryStability,
} from './schema.ts'

const DAY = 86_400_000

const DEFAULT_TYPES: Record<MemoryKind, { base: number; stabilityDays: number }> = {
  constraint: { base: 0.95, stabilityDays: 365 },
  decision: { base: 0.90, stabilityDays: 365 },
  anti_pattern: { base: 0.80, stabilityDays: 365 },
  preference: { base: 0.80, stabilityDays: 180 },
  procedure: { base: 0.75, stabilityDays: 180 },
  intention: { base: 0.70, stabilityDays: 30 },
  fact: { base: 0.60, stabilityDays: 60 },
  entity: { base: 0.50, stabilityDays: 90 },
  event: { base: 0.40, stabilityDays: 30 },
  scratch: { base: 0.20, stabilityDays: 3 },
}

const DEFAULT_SOURCES: Record<MemorySource, number> = {
  user_explicit: 1.00,
  user_implicit: 0.75,
  tool_observed: 0.70,
  system: 0.60,
  external_doc: 0.55,
  agent_inferred: 0.45,
}

const DEFAULT_STABILITIES: Record<MemoryStability, { decay: boolean; scale: number; ttlDays: number }> = {
  permanent: { decay: false, scale: 1, ttlDays: 0 },
  durable: { decay: true, scale: 1, ttlDays: 0 },
  ephemeral: { decay: true, scale: 1, ttlDays: 3 },
}

const typeEntry = (kind: MemoryKind) => {
  const fallback = DEFAULT_TYPES[kind]
  return z.strictObject({
    base: z.number().min(0).max(1).default(fallback.base),
    stabilityDays: z.number().positive().default(fallback.stabilityDays),
  }).prefault({})
}

const sourceEntry = (source: MemorySource) =>
  z.number().min(0).max(2).default(DEFAULT_SOURCES[source])

const stabilityEntry = (stability: MemoryStability) => {
  const fallback = DEFAULT_STABILITIES[stability]
  return z.strictObject({
    decay: z.boolean().default(fallback.decay),
    scale: z.number().positive().default(fallback.scale),
    ttlDays: z.number().nonnegative().default(fallback.ttlDays),
  }).prefault({})
}

const thresholdsSchema = z.strictObject({
  hot: z.number().min(0).max(1).default(0.6),
  warm: z.number().min(0).max(1).default(0.35),
  inject: z.number().min(0).max(1).default(0.15),
  archive: z.number().min(0).max(1).default(0.06),
  purge: z.number().min(0).max(1).default(0.02),
  review: z.number().gt(0).lt(1).default(0.5),
}).prefault({})

/** Validated weight-policy controls; every value is deployment-configurable. */
export const weightsSettings = z.strictObject({
  enabled: z.boolean().default(true),
  decay: z.boolean().default(true),
  floor: z.number().min(0).max(1).default(0.02),
  reinforcement: z.number().min(0).default(0.3),
  maxStabilityDays: z.number().positive().default(1095),
  defaultConfidence: z.number().min(0).max(1).default(1),
  defaultStability: z.enum(MEMORY_STABILITIES).default('durable'),
  types: z.strictObject(Object.fromEntries(MEMORY_KINDS.map(kind => [kind, typeEntry(kind)])) as {
    [K in MemoryKind]: ReturnType<typeof typeEntry>
  }).prefault({}),
  sources: z.strictObject(Object.fromEntries(MEMORY_SOURCES.map(source => [source, sourceEntry(source)])) as {
    [K in MemorySource]: ReturnType<typeof sourceEntry>
  }).prefault({}),
  stabilities: z.strictObject(Object.fromEntries(MEMORY_STABILITIES.map(stability => [stability, stabilityEntry(stability)])) as {
    [K in MemoryStability]: ReturnType<typeof stabilityEntry>
  }).prefault({}),
  thresholds: thresholdsSchema,
}).prefault({})

/** Resolved weight policy after schema defaults are applied. */
export type WeightSettings = z.output<typeof weightsSettings>

/** Retrieval temperature derived from a fact's current strength. */
export type MemoryTier = 'permanent' | 'hot' | 'warm' | 'cool' | 'cold' | 'archive'

/** Observable weight fields exposed by the service without changing stored records. */
export interface MemoryWeightView {
  /** Current strength in [0, 1]; pinned facts are always 1. */
  readonly weight: number
  /** Importance before time decay. */
  readonly importance: number
  /** Effective lifetime constant after reinforcement, capped by maxStabilityDays. */
  readonly stabilityDays: number
  /** Temperature derived from the current weight. */
  readonly tier: MemoryTier
  /** Confidence used in the importance calculation. */
  readonly confidence: number
  /** Source multiplier identity. */
  readonly source: MemorySource
  /** Stability class controlling decay and optional time-to-live. */
  readonly stability: MemoryStability
  /** Effective reinforcement count. */
  readonly uses: number
  /** Whether the owner pinned this fact. */
  readonly pinned: boolean
  /** Whether the fact is expired or below the injection threshold. */
  readonly stale: boolean
  /** Whether an ephemeral time-to-live has elapsed. */
  readonly expired: boolean
  /** Time-to-live deadline when the stability class sets one. */
  readonly expiresAt: number | undefined
  /** Next scheduled review when the fact decays. */
  readonly nextReviewAt: number | undefined
  /** Policy retention deadline derived from importance, stability and the archive threshold. */
  readonly retainUntil: number
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

function stabilityClassOf(fact: MemoryFact, policy: WeightSettings): MemoryStability {
  return fact.stability ?? policy.defaultStability
}

/**
 * Validate threshold ordering that a zod field schema cannot express.
 * @param policy - Parsed weight policy.
 */
export function assertWeightThresholds(policy: WeightSettings): void {
  const { hot, warm, inject, archive, purge } = policy.thresholds
  if (!(hot >= warm && warm >= inject && inject >= archive && archive >= purge)) {
    throw new Error('Memory weight thresholds must satisfy hot >= warm >= inject >= archive >= purge.')
  }
}

/**
 * Compute pre-decay importance I = clamp(type_base * source_mult * confidence).
 * @param fact - Active fact whose kind, source and optional confidence are assessed.
 * @param policy - Resolved weight policy.
 * @returns Importance in [0, 1].
 */
export function importanceOf(fact: MemoryFact, policy: WeightSettings): number {
  const base = policy.types[fact.kind].base
  const source = policy.sources[fact.source]
  const confidence = fact.confidence ?? policy.defaultConfidence
  return clamp(base * source * confidence, 0, 1)
}

/**
 * Compute the effective stability lifetime S in days.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @returns Positive lifetime constant capped at maxStabilityDays.
 */
export function stabilityDaysOf(fact: MemoryFact, policy: WeightSettings): number {
  const type = policy.types[fact.kind]
  const stability = policy.stabilities[stabilityClassOf(fact, policy)]
  const uses = fact.uses ?? 0
  const reinforced = type.stabilityDays * stability.scale * (1 + policy.reinforcement * uses)
  return Math.min(policy.maxStabilityDays, reinforced)
}

/**
 * Determine whether a fact's stability class and global policy allow decay.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @returns Whether elapsed time lowers the fact's weight.
 */
export function decaysOf(fact: MemoryFact, policy: WeightSettings): boolean {
  if (!policy.decay) return false
  const stability = policy.stabilities[stabilityClassOf(fact, policy)]
  return stability.decay
}

/**
 * Resolve an ephemeral time-to-live deadline.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @returns Deadline in epoch milliseconds, or undefined when no TTL applies.
 */
export function expiresAtOf(fact: MemoryFact, policy: WeightSettings): number | undefined {
  const stability = policy.stabilities[stabilityClassOf(fact, policy)]
  const ttlDays = stability.ttlDays
  return ttlDays > 0 ? fact.at + ttlDays * DAY : undefined
}

/**
 * Compute a fact's current strength.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Strength in [0, 1]; pinned facts return 1 and decayed values never fall below floor.
 */
export function weightOf(fact: MemoryFact, policy: WeightSettings, at: number): number {
  if (fact.pinned) return 1
  const importance = importanceOf(fact, policy)
  if (!decaysOf(fact, policy)) return clamp(Math.max(policy.floor, importance), 0, 1)
  const elapsedDays = Math.max(0, at - (fact.lastUsedAt ?? fact.at)) / DAY
  const strength = importance * Math.exp(-elapsedDays / stabilityDaysOf(fact, policy))
  return clamp(Math.max(policy.floor, strength), 0, 1)
}

/**
 * Check whether an ephemeral fact has passed its deadline.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Whether the fact is expired.
 */
export function isExpired(fact: MemoryFact, policy: WeightSettings, at: number): boolean {
  const expiresAt = expiresAtOf(fact, policy)
  return expiresAt !== undefined && at >= expiresAt
}

/**
 * Map a fact's strength to its retrieval temperature.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Tier; pinned facts are permanent and expired facts are archived.
 */
export function tierOf(fact: MemoryFact, policy: WeightSettings, at: number): MemoryTier {
  if (fact.pinned) return 'permanent'
  if (isExpired(fact, policy, at)) return 'archive'
  const weight = weightOf(fact, policy, at)
  const { hot, warm, inject, archive } = policy.thresholds
  if (weight >= hot) return 'hot'
  if (weight >= warm) return 'warm'
  if (weight >= inject) return 'cool'
  if (weight >= archive) return 'cold'
  return 'archive'
}

/**
 * Check whether a fact may enter default injection.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Whether the fact is unexpired and at or above the injection threshold.
 */
export function isInjectable(fact: MemoryFact, policy: WeightSettings, at: number): boolean {
  return !isExpired(fact, policy, at) && weightOf(fact, policy, at) >= policy.thresholds.inject
}

/**
 * Check whether a fact is stale for injection purposes.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Whether the fact is expired or below the injection threshold.
 */
export function isStale(fact: MemoryFact, policy: WeightSettings, at: number): boolean {
  return isExpired(fact, policy, at) || weightOf(fact, policy, at) < policy.thresholds.inject
}

/**
 * Compute the next review deadline for interval review.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @returns Deadline in epoch milliseconds, or undefined for pinned and non-decaying facts.
 */
export function nextReviewAtOf(fact: MemoryFact, policy: WeightSettings): number | undefined {
  if (fact.pinned || !decaysOf(fact, policy)) return undefined
  const anchor = Math.max(fact.lastUsedAt ?? fact.at, fact.lastReviewedAt ?? 0)
  const intervalDays = stabilityDaysOf(fact, policy) * Math.log(1 / policy.thresholds.review)
  return Math.round(anchor + intervalDays * DAY)
}

/**
 * Compute the policy retention period in days.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @returns Days until the archive threshold would be crossed, or 0 when importance is already at or below it.
 */
export function retentionDaysOf(fact: MemoryFact, policy: WeightSettings): number {
  const importance = importanceOf(fact, policy)
  if (importance <= policy.thresholds.archive) return 0
  return stabilityDaysOf(fact, policy) * Math.log(importance / policy.thresholds.archive)
}

/**
 * Compute the policy retention deadline.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @returns Epoch milliseconds until which the policy retains the fact absent reinforcement.
 */
export function retainUntilOf(fact: MemoryFact, policy: WeightSettings): number {
  return Math.round((fact.lastUsedAt ?? fact.at) + retentionDaysOf(fact, policy) * DAY)
}

/**
 * Describe all derived weight fields for one fact.
 * @param fact - Active fact.
 * @param policy - Resolved weight policy.
 * @param at - Evaluation time in epoch milliseconds.
 * @returns Derived values without mutating the stored record.
 */
export function describeWeight(fact: MemoryFact, policy: WeightSettings, at: number): MemoryWeightView {
  return {
    weight: weightOf(fact, policy, at),
    importance: importanceOf(fact, policy),
    stabilityDays: stabilityDaysOf(fact, policy),
    tier: tierOf(fact, policy, at),
    confidence: fact.confidence ?? policy.defaultConfidence,
    source: fact.source,
    stability: stabilityClassOf(fact, policy),
    uses: fact.uses ?? 0,
    pinned: fact.pinned,
    stale: isStale(fact, policy, at),
    expired: isExpired(fact, policy, at),
    expiresAt: expiresAtOf(fact, policy),
    nextReviewAt: nextReviewAtOf(fact, policy),
    retainUntil: retainUntilOf(fact, policy),
  }
}
