/** Compare explicitly labeled memory evaluations against a content-free shadow report. Never change a project. */
import { createHash } from 'node:crypto'
import { z } from 'zod'

const count = z.int().nonnegative()
const cutoff = z.number().min(0).max(1)
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u)
const totals = { withCandidates: count, facts: count, bytes: count }
const reportSchema = z.strictObject({
  version: z.literal(1), policy: sha256, timeZone: z.string().min(1).max(80),
  current: cutoff.optional(), observedDays: count.max(7), observations: count, compared: count,
  days: z.array(z.strictObject({ date: z.iso.date(), observations: count, compared: count, ...totals })).length(7),
  variants: z.array(z.strictObject({ threshold: cutoff, ...totals })).max(3),
})
const evaluationSchema = z.strictObject({
  version: z.literal(1), reportSha256: sha256, evaluationSha256: sha256, realUseConfirmed: z.boolean(),
  lambda: z.number().nonnegative(), mu: z.number().nonnegative(),
  variants: z.array(z.strictObject({
    threshold: cutoff, trials: count.positive(), passed: count, injectedTokens: count,
    evaluatedFacts: count, staleFacts: count, evaluatedPairs: count, conflicts: count,
  })).min(1).max(3),
})
/** An owner export with bounded rows, no content or identifiers and the measured policy digest. */
export type ShadowSummary = z.infer<typeof reportSchema>
type Evaluation = z.infer<typeof evaluationSchema>
type Sample = Evaluation['variants'][number]
type EmptySample = { threshold: number } & Record<Exclude<keyof Sample, 'threshold'>, null>
type Template = Pick<Evaluation, 'version' | 'reportSha256'> & {
  evaluationSha256: null
  realUseConfirmed: false
  lambda: null
  mu: null
  variants: EmptySample[]
}
type Coverage = Omit<ShadowSummary, 'days'> & {
  reportSha256: string
  missingDays: string[]
  missingComparisons: string[]
  configurationChanged: false
  automaticInjection: false
}
type Assessment = Pick<Evaluation, 'evaluationSha256' | 'lambda' | 'mu'> & {
  labelsSha256: string
  rows: (Sample & {
    passRate: number
    meanTokens: number
    staleRate: number | null
    conflictRate: number | null
    score: number | null
  })[]
  gaps: string[]
}
type Calibration = Coverage & (
  | { state: 'awaiting-evaluation' }
  | (Assessment & { state: 'insufficient-evidence' })
  | (Assessment & { state: 'owner-review'; candidates: number[] })
)

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error('Inconsistent calibration inputs')
}

function parseReport(input: string): ShadowSummary {
  const report = reportSchema.parse(JSON.parse(input))
  new Intl.DateTimeFormat('en', { timeZone: report.timeZone })
  const { days, variants, current, compared } = report
  check(report.observedDays === days.filter(day => day.observations > 0).length)
  check(report.observations === days.reduce((total, day) => total + day.observations, 0))
  check(compared === days.reduce((total, day) => total + day.compared, 0))
  const validTotals = (row: ShadowSummary['variants'][number] | ShadowSummary['days'][number], samples: number) =>
    row.withCandidates <= samples && row.facts >= row.withCandidates && row.facts <= row.withCandidates * 32
    && row.bytes >= row.facts && (row.bytes === 0) === (row.facts === 0)
  for (const [index, day] of days.entries()) {
    check(validTotals(day, day.observations) && day.compared <= day.observations)
    const previous = days[index - 1]
    if (previous) check(Date.parse(day.date) - Date.parse(previous.date) === 86_400_000)
  }
  check(current === undefined ? variants.length === 0 && compared === 0 : variants.some(item => item.threshold === current))
  for (const [i, row] of variants.entries()) {
    const previous = variants[i - 1]
    check(validTotals(row, compared) && (!previous || row.threshold > previous.threshold))
    if (row.threshold === current) {
      for (const key of ['withCandidates', 'facts', 'bytes'] as const) {
        const total = days.reduce((sum, day) => sum + day[key], 0)
        check(row[key] <= total && (compared !== report.observations || row[key] === total))
      }
    }
  }
  return report
}

function digest(input: string): string {
  return createHash('sha256').update(input).digest('hex')
}

/**
 * Create an empty evaluation sheet tied to an exact owner download. Fields for human decisions stay unset.
 * @param input - Original report text.
 * @returns A local calibration template without user content.
 */
export function calibrationTemplate(input: string): Template {
  const report = parseReport(input)
  return {
    version: 1, reportSha256: digest(input), evaluationSha256: null, realUseConfirmed: false, lambda: null, mu: null,
    variants: report.variants.map(({ threshold }) => ({
      threshold, trials: null, passed: null, injectedTokens: null,
      evaluatedFacts: null, staleFacts: null, evaluatedPairs: null, conflicts: null,
    })),
  }
}

/**
 * Use owner-supplied measurements on one shared evaluation set. Shadow bytes are never converted to tokens.
 * @param input - Exact content-free report downloaded from the memory panel.
 * @param labels - Completed evaluation sheet. Omit for a progress check.
 * @returns Coverage gaps or scores, with injection and acceptance always left to the owner.
 */
export function compareShadow(input: string, labels?: string): Calibration {
  const report = parseReport(input)
  const base: Coverage = {
    version: 1, policy: report.policy, reportSha256: digest(input), observedDays: report.observedDays,
    missingDays: report.days.filter(day => !day.observations).map(day => day.date),
    observations: report.observations, compared: report.compared, current: report.current,
    missingComparisons: report.days.filter(day => day.observations && !day.compared).map(day => day.date),
    variants: report.variants, timeZone: report.timeZone,
    configurationChanged: false, automaticInjection: false,
  }
  if (labels === undefined) return { ...base, state: 'awaiting-evaluation' }
  const measured = evaluationSchema.parse(JSON.parse(labels))
  check(measured.reportSha256 === base.reportSha256 && measured.variants.length === report.variants.length)
  const rows = measured.variants.map((row, index) => {
    check(row.threshold === report.variants[index]?.threshold && row.trials === measured.variants[0]?.trials)
    check(row.passed <= row.trials && row.staleFacts <= row.evaluatedFacts && row.conflicts <= row.evaluatedPairs)
    check((row.evaluatedFacts === 0) === (row.injectedTokens === 0))
    const passRate = row.passed / row.trials
    const meanTokens = row.injectedTokens / row.trials
    const staleRate = row.evaluatedFacts ? row.staleFacts / row.evaluatedFacts : null
    const conflictRate = row.evaluatedPairs ? row.conflicts / row.evaluatedPairs : null
    const score = staleRate === null ? null : passRate - measured.lambda * meanTokens - measured.mu * staleRate
    check(score === null || Number.isFinite(score))
    return { ...row, passRate, meanTokens, staleRate, conflictRate, score }
  })
  const gaps = [
    ...(!measured.realUseConfirmed ? ['real-use'] : []),
    ...(base.missingDays.length ? ['calendar'] : []),
    ...(!report.compared || rows.length < 2 || base.missingComparisons.length ? ['comparisons'] : []),
    ...(rows.some(row => row.score === null) ? ['fact-labels'] : []),
    ...(rows.some(row => row.conflictRate === null) ? ['conflict-labels'] : []),
  ]
  const result = { ...base, evaluationSha256: measured.evaluationSha256, labelsSha256: digest(labels),
    lambda: measured.lambda, mu: measured.mu, rows, gaps }
  if (gaps.length) return { ...result, state: 'insufficient-evidence' }
  const best = Math.max(...rows.flatMap(row => row.score === null ? [] : [row.score]))
  return { ...result, state: 'owner-review',
    candidates: rows.filter(row => row.score === best).map(row => row.threshold) }
}
