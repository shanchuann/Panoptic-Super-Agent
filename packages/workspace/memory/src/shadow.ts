/** Memory observation totals for seven consecutive Host calendar dates, including empty dates. */
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ShadowSummary } from './calibration.ts'
import type { MemoryObservationId, MemoryShadowObservation, ShadowComparison } from './schema.ts'

function localDate(date: Date): string {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-')
}

function counts() {
  return { withCandidates: 0, facts: 0, bytes: 0 }
}

function accumulate(row: ReturnType<typeof counts>, count: number, bytes: number): void {
  if (count) row.withCandidates++
  row.facts += count
  row.bytes += bytes
}

/**
 * Count every observation in the window, including those beyond the raw history page limit.
 * Only compare measurements taken together under the requested policy. Never reconstruct old selections.
 * @param project - Authorized project.
 * @param at - Instant of the owner read, in milliseconds since the epoch.
 * @param observations - Unpaged, validated memory observations.
 * @param comparison - Lookup of the optional measurements taken with one observation.
 * @param policy - Digest of the current selection policy.
 * @param thresholds - Sorted cutoffs sampled under the current policy.
 * @param current - Configured injection cutoff, omitted when weights are off.
 * @returns Local calendar totals with no project, Session, observation or fact identifiers.
 */
export function summarizeShadow(project: WorkspaceId, at: number, observations: Iterable<[MemoryObservationId, MemoryShadowObservation]>,
  comparison: (id: MemoryObservationId) => ShadowComparison | undefined, policy: string, thresholds: readonly number[],
  current?: number): ShadowSummary {
  const now = new Date(at)
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + index - 6, 12)
    return { date: localDate(date), observations: 0, compared: 0, ...counts() }
  })
  const byDay = new Map(days.map(day => [day.date, day]))
  const variants = thresholds.map(threshold => ({ threshold, ...counts() }))
  for (const [id, row] of observations) {
    if (row.project !== project || row.at > at) continue
    const day = byDay.get(localDate(new Date(row.at)))
    if (!day) continue
    day.observations++
    accumulate(day, row.facts.length, row.bytes)
    if (current === undefined) continue
    const sample = comparison(id)
    if (!sample || sample.project !== project || sample.id !== id || sample.policy !== policy
      || sample.selections.length !== variants.length
      || sample.selections.some((item, index) => item.threshold !== variants[index]?.threshold)) continue
    const reference = sample.selections.find(item => item.threshold === current)
    if (reference?.bytes !== row.bytes || reference.count !== row.facts.length) continue
    day.compared++
    for (const [index, item] of sample.selections.entries()) {
      const total = variants[index]
      if (total) accumulate(total, item.count, item.bytes)
    }
  }
  return {
    version: 1, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    days, observedDays: days.filter(day => day.observations > 0).length,
    observations: days.reduce((sum, day) => sum + day.observations, 0),
    compared: days.reduce((sum, day) => sum + day.compared, 0),
    policy, variants, ...(current === undefined ? {} : { current }),
  }
}
