/** Endpoint and header checks for user-managed model routes. */
import { LlmError } from '@deepseek-ai/dsh-llm'

/**
 * Validate a complete provider prefix before resolving any credential.
 * @param value - Draft or configured endpoint.
 * @returns Canonical endpoint used to compare a stored credential binding.
 */
export function endpointIdentity(value: string): string {
  const url = URL.parse(value)
  if (!url || url.username || url.password || /[?#\\]/u.test(value)
    || !(url.protocol === 'https:' || (url.protocol === 'http:'
      && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new LlmError('Use an HTTPS model endpoint or loopback HTTP, without credentials, queries or fragments.', 'INVALID_ENDPOINT')
  }
  return url.href.replace(/\/+$/u, '')
}

const allowedHeaders = new Set([
  'accept', 'user-agent', 'x-company', 'x-company-code', 'openai-organization', 'openai-project',
  'anthropic-beta', 'http-referer', 'x-title', 'x-opencode-session',
])

/**
 * Restrict metadata supplied by a managed provider. Authentication belongs to credentials.
 * @param headers - Configured extra headers.
 */
export function checkModelHeaders(headers: Readonly<Record<string, string>> | undefined): void {
  for (const name of Object.keys(headers ?? {})) {
    if (!allowedHeaders.has(name.toLowerCase())) {
      throw new LlmError('Unsupported custom model header. Store the API key as a credential.', 'INVALID_MODEL_HEADER')
    }
  }
}
