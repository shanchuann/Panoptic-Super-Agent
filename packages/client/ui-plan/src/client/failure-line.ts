/** Plan preview failures in the current locale. */
import type { RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'

/**
 * Explain a failed plan read in the current locale.
 * @param t - Plan namespace translator.
 * @param failure - Failure reported by the resource provider.
 * @returns A user-facing reason that omits transport and provider diagnostics.
 */
export function planFailureLine(t: TranslateNS<'plan'>, failure: RemoteFailure): string {
  switch (failure.code) {
    case 'plan/invalid-address': return t('preview.invalidAddress')
    case 'plan/unavailable': return t('preview.historyUnavailable')
    case 'plan/not-found': return t('preview.notFound')
    case 'remote-access/denied': return t('preview.denied')
    // A failed history transport can include private paths in its diagnostic.
    default: return t('preview.historyUnavailable')
  }
}
