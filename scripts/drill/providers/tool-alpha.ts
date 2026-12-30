/** Drill tool provider (alpha): registers the shared probe tool and an alpha-only tool. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name. */
export const name = 'drill-tool-provider-alpha'
/** Registers tools on the shared registry. */
export const inject = ['tools']

/**
 * Register the alpha tool set through the unchanged public registry seam.
 * @param ctx - context carrying `ctx.tools`.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'drill_echo',
    description: 'Shared drill probe supplied by alpha',
    parameters: { text: { type: 'string', required: true, description: 'Text to echo' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: args => Promise.resolve('alpha:' + args.text),
  }))
  ctx.tools.register(defineTool({
    name: 'drill_alpha_only',
    description: 'Tool present only while the alpha provider is loaded',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: () => Promise.resolve('alpha-only'),
  }))
}
