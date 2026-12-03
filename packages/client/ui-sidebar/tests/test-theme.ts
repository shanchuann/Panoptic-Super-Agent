/** Theme service used by the sidebar slot fixture. */
import type { Context } from '@deepseek-ai/cordis'
import { vi, type Mock } from 'vitest'

/**
 * Provide the light theme and capture theme changes requested by the sidebar.
 * @param ctx - Context that owns the mounted sidebar's service.
 * @returns Setter spy for theme selection assertions.
 */
export function provideSidebarTestTheme(ctx: Context): Mock {
  const setTheme = vi.fn()
  ctx.provide('theme', { getTheme: () => ({ active: { colorScheme: 'light' } }), setTheme } as never)
  return setTheme
}
