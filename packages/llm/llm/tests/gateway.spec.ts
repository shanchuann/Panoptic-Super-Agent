/** Project model selection, admission and bounded recovery. */
import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, nextProjectModel } from '@deepseek-ai/dsh-llm'
import type { ProjectModelPolicy, ProjectModelRequest, StreamChunk } from '@deepseek-ai/dsh-llm'

const capabilities = { text: true, image: false, audio: false, tools: true, cache: true, contextWindow: 8192 }
const policy: ProjectModelPolicy = {
  tiers: { strong: 'large', medium: 'mid', cheap: 'small' },
  fallback: ['mid'], roles: {}, timeoutMs: 5000,
  capabilities: id => id === 'mid' ? { ...capabilities, image: true } : capabilities,
}
const request: ProjectModelRequest = { provider: 'local', role: 'researcher', maxSteps: 8, durationMs: 8000 }

async function setup(config?: ProjectModelPolicy) {
  class Adapter extends LlmAdapter {
    override projectPolicy() { return config }
    async * stream(): AsyncGenerator<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } } }
  }
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['local'], new Adapter())
  return ctx.llm
}

describe('project model routing', () => {
  it('keeps unconfigured providers on the caller selection', async () => {
    const llm = await setup()
    expect(llm.resolve(request)).toBeUndefined()
    expect(llm.resolve({ ...request, provider: 'replay' })).toBeUndefined()
  })

  it('selects by role and honors provider overrides without lowering Lead and Verify', async () => {
    const llm = await setup({ ...policy, roles: { writer: 'medium' } })
    expect(llm.resolve(request)).toMatchObject({ model: 'small', tier: 'cheap', timeoutMs: 5000,
      provider: 'local', capabilities, fallback: [{ model: 'mid' }], maxSteps: 8, durationMs: 8000 })
    for (const role of ['lead', 'verifier'] as const) {
      expect(llm.resolve({ ...request, role })).toMatchObject({ model: 'large', fallback: [] })
    }
    for (const role of ['builder', 'writer'] as const) {
      expect(llm.resolve({ ...request, role })).toMatchObject({ model: 'mid' })
    }
    expect(llm.resolve({ ...request, durationMs: 100 })?.timeoutMs).toBe(100)
    expect(() => llm.resolve({ ...request, requires: ['audio'] })).toThrow(/audio/)
    expect(() => llm.resolve({ ...request, minContext: 9000 })).toThrow(/context/)
    expect(() => llm.resolve({ ...request, maxSteps: 0 })).toThrow(/limit/i)
  })

  it('switches on transport failures, escalates once, and stops after exhaustion', async () => {
    const llm = await setup(policy)
    const spec = llm.resolve(request)
    if (!spec) throw new Error('expected policy')
    expect(nextProjectModel(spec, 'small', 'RATE_LIMIT', 1)).toMatchObject({ model: 'mid' })
    expect(nextProjectModel(spec, 'mid', 'TIMEOUT', 2)).toMatchObject({ model: 'large' })
    expect(nextProjectModel(spec, 'large', 'TIMEOUT', 3)).toBeUndefined()
    expect(nextProjectModel(spec, 'small', 'ABORTED', 1)).toBeUndefined()
    for (const code of ['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'MODEL_CAPABILITY']) {
      expect(nextProjectModel({ ...spec, retryableCodes: [code] }, 'small', code, 1)).toBeUndefined()
    }
    expect(nextProjectModel(spec, 'small', 'INVALID_REQUEST', 1)).toBeUndefined()
    expect(nextProjectModel({ ...spec, maxSteps: 1 }, 'small', 'RATE_LIMIT', 1)).toBeUndefined()
    expect(nextProjectModel({ ...spec, maxRetries: 0 }, 'small', 'TIMEOUT', 1)).toBeUndefined()
  })
})
