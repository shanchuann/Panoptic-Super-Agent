/** Browser-local PCS accent preference and its document projection. */

const STORAGE_KEY = 'pcs.theme.accent'
const ACCENT_TOKEN = '--pcs-accent'

/**
 * Normalize a stored or entered RGB hex color.
 * @param value - CSS hex text including the leading hash.
 * @returns six lower-case RGB digits with a hash, or undefined for invalid text.
 */
export function normalizeAccent(value: string): string | undefined {
  const hex = value.trim().toLowerCase()
  if (/^#[0-9a-f]{3}$/u.test(hex)) return '#' + [...hex.slice(1)].map(digit => digit + digit).join('')
  return /^#[0-9a-f]{6}$/u.test(hex) ? hex : undefined
}

/**
 * Read the browser-local override or use the shipped palette.
 * @returns the normalized RGB override or an empty string for the shipped palette.
 */
export function readAccent(): string {
  try {
    return normalizeAccent(window.localStorage.getItem(STORAGE_KEY) ?? '') ?? ''
  } catch (error) {
    if (error instanceof DOMException) return ''
    throw error
  }
}

/**
 * Project a validated color onto the PCS-themed document.
 * @param color - normalized accent or an empty string to clear it.
 */
export function applyAccent(color: string): void {
  const body = document.body
  if (color === '') {
    body.removeAttribute('data-pcs-accent')
    body.style.removeProperty(ACCENT_TOKEN)
  } else {
    body.style.setProperty(ACCENT_TOKEN, color)
    body.setAttribute('data-pcs-accent', color)
  }
}

/**
 * Save an accent when browser storage is available.
 * @param color - normalized accent or an empty string for the shipped palette.
 */
export function persistAccent(color: string): void {
  try {
    if (color === '') window.localStorage.removeItem(STORAGE_KEY)
    else window.localStorage.setItem(STORAGE_KEY, color)
  } catch (error) {
    if (!(error instanceof DOMException)) throw error
  }
}
