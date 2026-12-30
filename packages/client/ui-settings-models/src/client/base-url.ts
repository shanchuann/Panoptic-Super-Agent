/** Validate and test the endpoint shared by model provider forms. */
import type { ModelsOperations } from './operations.ts'
import type { ProbeTarget } from './ModelListEditor.tsx'
import type { en } from './locales.ts'

/**
 * Normalize allowed provider addresses for credential binding.
 * @param value - Provider prefix without surrounding whitespace.
 * @returns The canonical prefix or undefined for an unsafe address.
 */
export function modelEndpoint(value: string | undefined): string | undefined {
  if (!value || /[?#\\]/u.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      return url.href.replace(/\/+$/u, '')
    }
  } catch {
    return undefined
  }
}

/**
 * Check that an endpoint uses HTTPS or loopback HTTP.
 * @param value - Endpoint text with surrounding whitespace removed.
 * @returns Whether the endpoint uses an accepted transport.
 */
export function isHttpUrl(value: string): boolean {
  return modelEndpoint(value) !== undefined
}

/**
 * Require a live listing and an exact match for each explicitly configured model.
 * @param operations - Existing model discovery transport.
 * @param target - Current provider form and optional one-shot key.
 * @param models - Required model ids.
 * @returns A localized error key, or undefined when the profile is ready to save.
 */
export async function testModelEndpoint(
  operations: ModelsOperations, target: ProbeTarget, models: readonly string[],
): Promise<keyof typeof en | undefined> {
  const { settingsNs, ...request } = target
  try {
    const result = await operations.discoverModels(settingsNs, { ...request, testEndpoint: true })
    if (result.kind === 'refused') return 'projectConnectionFailed'
    const found = new Set(result.models.map(model => model.id))
    if (!found.size || models.some(id => !found.has(id))) return 'projectModelUnavailable'
    return undefined
  } catch {
    // A transport exception may contain the typed credential or untrusted response body.
    return 'projectConnectionFailed'
  }
}
