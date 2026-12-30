import { describe, expect, it } from 'vitest'
import { assertServiceable, Config, resolveProfiles, type Options } from '../src/config.ts'

/** Validate one hand-declared route, with the caller's fields layered onto it. */
const routeWith = (profile: Record<string, unknown>): (() => unknown) =>
  () => ({ providers: Config({
    providers: {
      'acme-gateway': {
        api: 'openai-completions',
        baseURL: 'https://acme.test',
        models: [{ id: 'm' }],
        ...profile,
      },
    },
  }).providers.get() })

/** Validate that route with the caller's fields on its single model entry. */
const configWith = (model: Record<string, unknown>): (() => unknown) =>
  routeWith({ models: [{ id: 'm', ...model }] })

describe('reasoning schema boundary', () => {
  it('accepts an empty provider section and propagates unexpected catalog failures', () => {
    expect(() => { assertServiceable({}) }).not.toThrow()
    const failure = new TypeError('model metadata lookup failed')
    expect(() => resolveProfiles({ openrouter: { models: [{
      id: '111',
      get name(): string { throw failure },
    }], api: 'openai-completions' } }, 'deferred')).toThrow(failure)
  })

  it('rejects a level pi-ai does not know at the write that produced it', () => {
    expect(configWith({ reasoningEfforts: { ultra: 'x' } })).toThrow(/"off"/)
    expect(configWith({ reasoningEfforts: { high: 42 } })).toThrow()
  })

  it('keeps false distinguishable from an absent declaration', () => {
    type Materialized = { providers: Record<string, { models?: { reasoningEfforts?: unknown }[] }> }
    const withFalse = configWith({ reasoningEfforts: false })() as Materialized
    expect(withFalse.providers['acme-gateway']?.models?.[0]?.reasoningEfforts).toBe(false)
    const absent = configWith({})() as Materialized
    expect(absent.providers['acme-gateway']?.models?.[0]?.reasoningEfforts).toBeUndefined()
  })

  it('rejects a thinking format outside the offered set', () => {
    expect(configWith({ compat: { thinkingFormat: 'quantum' } })).toThrow(/expected/)
  })

  it('accepts Baseten template arguments and completion controls', () => {
    expect(configWith({
      compat: {
        supportsFinishReason: false,
        thinkingFormat: 'baseten',
        chatTemplateArgs: { enable_thinking: { $var: 'thinking.enabled' } },
        supportsThinkingTokenBudget: true,
      },
    })).not.toThrow()
  })
})

describe('modality schema boundary', () => {
  it('rejects a modality pi-ai does not know, at either level', () => {
    expect(configWith({ input: ['audio'] })).toThrow(/expected/)
    expect(routeWith({ defaultInput: ['text', 'audio'] })).toThrow(/expected/)
  })

  it('refuses a route whose models could accept nothing', () => {
    // The pair the settings seam runs: the schema accepts the empty list as
    // well-typed, and the namespace validator is what refuses it. Asserting
    // only the schema would report this route as writable.
    expect(routeWith({ defaultInput: [] })).not.toThrow()
    expect(() => { assertServiceable(routeWith({ defaultInput: [] })() as Options) })
      .toThrow(/defaultInput must name at least one modality/)
  })

  type Materialized = {
    providers: Record<string, { defaultInput?: unknown; models?: { input?: unknown }[] }>
  }

  it('materializes an absent entry list as empty and an absent route list as text', () => {
    // The empty-list inheritance rule exists because of exactly this: an entry
    // that declares nothing reaches resolution as `[]`, not as `undefined`.
    const absent = configWith({})() as Materialized
    expect(absent.providers['acme-gateway']?.models?.[0]?.input).toEqual([])
    expect(absent.providers['acme-gateway']?.defaultInput).toEqual(['text'])
  })
})

describe('request image policy bounds', () => {
  it.each([
    ['requestImagePixelBudget', 0, /requestImagePixelBudget must be a positive safe integer/],
    ['requestImagePixelBudget', Number.MAX_SAFE_INTEGER + 1, /requestImagePixelBudget must be a positive safe integer/],
    ['requestImageMaxBytes', 0, /requestImageMaxBytes must be a positive safe integer/],
    ['requestImageMaxBytes', 1.5, /requestImageMaxBytes must be a positive safe integer/],
  ] as const)('rejects %s=%s at service resolution', (field, value, message) => {
    const programmatic = {
      providers: {
        'acme-gateway': {
          api: 'openai-completions',
          baseURL: 'https://acme.test',
          models: [{ id: 'm' }],
          [field]: value,
        },
      },
    } as Options
    expect(() => {
      assertServiceable(programmatic)
    }).toThrow(message)
  })
})

describe('project model profiles', () => {
  const profile = {
    api: 'openai-completions', apiKeyEnv: 'TEST_REF', baseURL: 'https://models.test/v1/',
    models: [{ id: 'm' }, { id: 's' }],
    projectModels: { strong: 's', medium: 'm', cheap: 'm', fallback: ['s'] },
  }

  it('requires configured ids, strong verification and known role names', () => {
    const resolved = resolveProfiles({ test: profile }).get('test')
    expect(resolved?.projectModels).toEqual(profile.projectModels)
    expect(() => routeWith({ projectModels: { strong: 's' } })()).toThrow()
    for (const patch of [
      { strong: 'absent' }, { roles: { lead: 'cheap' as const } }, { roles: { verifier: 'medium' as const } },
      { fallback: ['missing'] },
    ]) {
      expect(() => resolveProfiles({ test: { ...profile, projectModels: { ...profile.projectModels, ...patch } } })).toThrow()
    }
  })

  it('lets a user layer disable role routing supplied by the base profile', () => {
    expect(routeWith({ projectModels: false })()).toMatchObject({
      providers: { 'acme-gateway': { projectModels: false } },
    })
    expect(() => routeWith({ projectModels: true })()).toThrow()
    expect(resolveProfiles({ test: { ...profile, projectModels: false } }).get('test')?.projectModels).toBe(false)
  })

  it('binds a stored key to the configured endpoint and protocol', () => {
    const update = (patch: Partial<typeof profile>) => () => {
      assertServiceable({ providers: { test: { ...profile, ...patch } } }, { providers: { test: profile } })
    }
    expect(update({ baseURL: 'https://models.test/v1' })).not.toThrow()
    expect(update({ baseURL: 'https://other.test/v1' })).toThrow(/credential reference/)
    expect(update({ baseURL: 'https://models.test/v2' })).toThrow(/credential reference/)
    expect(update({ api: 'anthropic-messages' })).toThrow(/credential reference/)
    expect(update({ baseURL: 'https://other.test/v1', apiKeyEnv: 'OTHER_REF' })).not.toThrow()
  })

  it('does not accept credentials or arbitrary metadata in managed headers', () => {
    for (const key of ['Authorization', 'X-API-KEY', 'Host', 'Cookie', 'X-Custom']) {
      const check = () => resolveProfiles({ test: { ...profile, headers: { [key]: 'private-marker' } } })
      expect(check).toThrow(/Unsupported custom model header/)
      expect(check).not.toThrow(/private-marker/)
    }
    expect(() => resolveProfiles({ test: { ...profile, headers: { 'OpenAI-Organization': 'org' } } })).not.toThrow()
  })

  it('keeps the endpoint binding when a route is copied, renamed or removed in the same save', () => {
    const previous = { providers: { first: profile } }
    const equivalent = { ...profile, baseURL: 'https://MODELS.test:443/v1' }
    expect(() => { assertServiceable({ providers: { renamed: equivalent } }, previous) }).not.toThrow()
    expect(() => resolveProfiles({ first: profile, second: equivalent })).not.toThrow()
    for (const other of [{ ...profile, baseURL: 'https://other.test/v1' }, { ...profile, api: 'anthropic-messages' }]) {
      expect(() => { assertServiceable({ providers: { renamed: other } }, previous) }).toThrow(/credential reference/)
      expect(() => { assertServiceable({ providers: { first: profile, copy: other } }, previous) }).toThrow(/credential reference/)
      expect(() => resolveProfiles({ first: profile, copy: other })).toThrow(/credential reference/)
    }
    expect(() => {
      assertServiceable({ providers: { openai: { apiKeyEnv: 'TEST_REF' } } }, {
        providers: { anthropic: { apiKeyEnv: 'TEST_REF' } },
      })
    }).toThrow(/credential reference/)
  })
})
