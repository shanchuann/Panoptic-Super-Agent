/** Local threshold evaluation uses owner measurements. No fixture data is admitted to a live observation history. */
import { describe, expect, it } from 'vitest'
import { calibrationTemplate, compareShadow } from '../src/calibration.ts'

const sample = (observed = 7, compared = observed) => JSON.stringify({
  version: 1, timeZone: 'Asia/Shanghai', policy: 'b'.repeat(64), current: 0.15,
  observedDays: observed, observations: observed, compared,
  days: Array.from({ length: 7 }, (_, index) => {
    const count = Number(index < observed)
    return { date: '2025-02-0' + String(index + 1), observations: count, compared: Number(index >= observed - compared && index < observed),
      withCandidates: count, facts: count, bytes: 56 * count }
  }),
  variants: [0.06, 0.15, 0.35].map(threshold => ({
    threshold, withCandidates: compared, facts: compared, bytes: compared * 56,
  })),
})

function labels(input: string) {
  const form = calibrationTemplate(input)
  return {
    ...form, evaluationSha256: 'c'.repeat(64), realUseConfirmed: true, lambda: 0.001, mu: 0.25,
    variants: form.variants.map((row, index) => ({
      ...row, trials: 100, passed: [91, 89, 80][index], injectedTokens: [12_000, 4_000, 2_000][index],
      evaluatedFacts: 100, staleFacts: [20, 3, 0][index], evaluatedPairs: 10, conflicts: [1, 0, 0][index],
    })),
  }
}

describe('memory shadow calibration', () => {
  it('distinguishes coverage from independent labeled results and leaves settings unchanged', () => {
    const input = sample()
    const form = labels(input)
    expect(compareShadow(input)).toMatchObject({ state: 'awaiting-evaluation', automaticInjection: false })
    expect(calibrationTemplate(input)).toMatchObject({ realUseConfirmed: false, lambda: null, mu: null })
    const output = compareShadow(input, JSON.stringify(form))
    expect(output).toMatchObject({ state: 'owner-review', configurationChanged: false, automaticInjection: false, candidates: [0.15] })
    expect(JSON.stringify(output)).not.toContain('2025-')
    expect(compareShadow(input, JSON.stringify({ ...form, realUseConfirmed: false }))).toMatchObject({
      state: 'insufficient-evidence', gaps: ['real-use'],
    })
    const short = sample(5)
    expect(compareShadow(short, JSON.stringify(labels(short)))).toMatchObject({
      state: 'insufficient-evidence', gaps: ['calendar'], missingDays: ['2025-02-06', '2025-02-07'],
    })
    form.variants[0] = { ...form.variants[0]!, evaluatedFacts: 0, staleFacts: 0, injectedTokens: 0 }
    expect(compareShadow(input, JSON.stringify(form))).toMatchObject({ state: 'insufficient-evidence', gaps: ['fact-labels'] })
  })

  it('keeps policy changes and unmeasured conflicts visible when daily counts alone look complete', () => {
    const input = sample(7, 6)
    const form = labels(input)
    expect(compareShadow(input, JSON.stringify(form))).toMatchObject({
      state: 'insufficient-evidence', gaps: ['comparisons'], missingComparisons: ['2025-02-01'],
    })
    form.variants[0] = { ...form.variants[0]!, evaluatedPairs: 0, conflicts: 0 }
    expect(compareShadow(input, JSON.stringify(form))).toMatchObject({ gaps: ['comparisons', 'conflict-labels'] })
    expect(() => compareShadow(input, '')).toThrow()
  })

  it('rejects repeated dates, private fields, unrelated measurements and denominator changes', () => {
    const input = sample()
    const form = labels(input)
    expect(() => compareShadow(input.replace('2025-02-03', '2025-02-02'))).toThrow()
    expect(() => compareShadow(input.replace('"version"', '"query":"hidden","version"'))).toThrow()
    expect(() => compareShadow(input.replace('"observations":7', '"observations":9'))).toThrow()
    expect(() => compareShadow(input, JSON.stringify(calibrationTemplate(input)))).toThrow()
    expect(() => compareShadow(sample(6), JSON.stringify(form))).toThrow()
    for (const edit of [{ passed: 101 }, { trials: 101 }, { staleFacts: 101 }, { threshold: 0.7 }, { conflicts: 11 }]) {
      const other = structuredClone(form)
      Object.assign(other.variants[0]!, edit)
      expect(() => compareShadow(input, JSON.stringify(other))).toThrow()
    }
  })
})
