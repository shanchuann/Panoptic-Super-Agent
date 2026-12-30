/** Role selection before step assembly. The request and every alternate use one provider's own catalog. */
import { HarnessError } from './error.ts'
import type { ResolvedRetryPolicy } from './retry-policy.ts'
import type { LlmFailure } from './types.ts'

/** Project roles map to models, independently of tool permissions. */
export const projectModelRoles = {
  lead: 'strong', verifier: 'strong', reviewer: 'strong', builder: 'medium',
  worker: 'medium', researcher: 'cheap', writer: 'cheap',
} as const
/** Host-assigned role used for model selection. */
export type ProjectModelRole = keyof typeof projectModelRoles
/** Named quality levels in a provider's project settings. */
export type ProjectModelTier = typeof projectModelRoles[ProjectModelRole]

/** Transport and input capabilities of a single catalog entry. */
export interface ProjectModelCapabilities {
  readonly text: boolean
  readonly image: boolean
  readonly audio: boolean
  readonly tools: boolean
  readonly cache: boolean
  readonly contextWindow: number
}

/** Adapter-owned policy bound to one provider catalog generation. */
export interface ProjectModelPolicy {
  readonly tiers: Readonly<Record<ProjectModelTier, string>>
  readonly roles: Readonly<Partial<Record<ProjectModelRole, ProjectModelTier>>>
  readonly fallback: readonly string[]
  readonly timeoutMs: number
  /**
   * @param model - Exact catalog entry.
   * @returns Capabilities or a configuration error.
   */
  readonly capabilities: (model: string) => ProjectModelCapabilities
}

/** Input to one role selection, with the remaining Run limits. */
export interface ProjectModelRequest {
  readonly provider: string
  readonly role: ProjectModelRole
  readonly maxSteps: number
  readonly durationMs: number
  readonly requires?: readonly Exclude<keyof ProjectModelCapabilities, 'contextWindow'>[]
  readonly minContext?: number
}

/** One candidate bound to an exact provider and model. */
export interface ProjectModelRoute {
  readonly provider: string
  readonly model: string
  readonly capabilities: ProjectModelCapabilities
}

/** Resolved model and the bounded recovery choices for the current subtask. */
export interface ProjectModelSpec extends ProjectModelRoute {
  readonly role: ProjectModelRole
  readonly tier: ProjectModelTier
  readonly maxSteps: number
  readonly durationMs: number
  readonly timeoutMs: number
  readonly maxRetries: number
  readonly retryableCodes: readonly string[]
  readonly fallback: readonly ProjectModelRoute[]
  readonly strong: ProjectModelRoute
}

/**
 * Resolve one project role without changing any session or adapter state.
 * @param request - Project role, required inputs and remaining limits.
 * @param policy - Provider-owned mapping and capability lookup.
 * @param retry - Registration's upper bound on retries.
 * @returns Checked model and same-provider alternatives.
 */
export function resolveProjectModel(
  request: ProjectModelRequest, policy: ProjectModelPolicy, retry: ResolvedRetryPolicy,
): ProjectModelSpec {
  const { provider, role, maxSteps, durationMs } = request
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || !Number.isFinite(durationMs) || durationMs <= 0) {
    throw new HarnessError('Project model limit reached', 'PROJECT_LIMIT')
  }
  const tier = role === 'lead' || role === 'verifier' ? 'strong' : policy.roles[role] ?? projectModelRoles[role]
  const model = policy.tiers[tier]
  const candidate = (id: string): ProjectModelRoute => {
    const capabilities = policy.capabilities(id)
    for (const key of request.requires ?? ['text']) {
      if (!capabilities[key]) throw new HarnessError('Selected model does not support ' + key, 'MODEL_CAPABILITY')
    }
    if ((request.minContext ?? 0) > capabilities.contextWindow) {
      throw new HarnessError('Selected model has insufficient context', 'MODEL_CAPABILITY')
    }
    return { provider, model: id, capabilities }
  }
  const primary = candidate(model)
  const strong = tier === 'strong' ? primary : candidate(policy.tiers.strong)
  const fallback = [...new Set(policy.fallback)]
    .filter(id => id !== model && (tier !== 'strong' || (id !== policy.tiers.medium && id !== policy.tiers.cheap)))
    .map(candidate)
  return {
    ...primary, role, tier, maxSteps, durationMs, timeoutMs: Math.min(policy.timeoutMs, durationMs),
    maxRetries: Math.min(maxSteps - 1, retry.mode === 'normal' ? retry.maxRetries : maxSteps - 1),
    retryableCodes: retry.mode === 'normal' ? retry.retryableCodes : ['TIMEOUT', 'RATE_LIMIT', 'SERVER', 'TRANSPORT'],
    fallback, strong,
  }
}

const terminalFailures = new Set([
  'AUTH', 'ABORTED', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'NO_CREDENTIAL_STORE',
  'MODEL_CAPABILITY', 'PROJECT_LIMIT', 'INVALID_REQUEST',
])

/**
 * Identify project failures that even a retry-all provider policy cannot recover.
 * @param failure - Provider failure before delegation to any recovery handler.
 * @returns Whether this request must terminate without another attempt.
 */
export function stopsProjectModelRetry(failure: Pick<LlmFailure, 'code' | 'status'>): boolean {
  return failure.status === 401 || failure.status === 403 || terminalFailures.has(failure.code)
}

/**
 * Choose a retry after a failed model response, before any tool execution.
 * @param spec - Choices captured for this subtask.
 * @param current - Failed model.
 * @param code - Normalized failure classification.
 * @param failures - Consecutive failed attempts including this one.
 * @returns Next approved route, or undefined when recovery must stop.
 */
export function nextProjectModel(
  spec: ProjectModelSpec, current: string, code: string, failures: number,
): ProjectModelRoute | undefined {
  if (failures > spec.maxRetries || failures >= spec.maxSteps || failures > 2 || stopsProjectModelRetry({ code })
    || !spec.retryableCodes.includes(code)) return
  if (failures === 2 && current !== spec.strong.model && spec.tier !== 'strong') return spec.strong
  if (current === spec.strong.model && spec.tier !== 'strong') return
  const alternate = spec.fallback[failures - 1]
  if (alternate !== undefined) return alternate
  if (failures === 1 && spec.model !== spec.strong.model) return spec
}
