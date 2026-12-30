/** Drill tool provider (beta): replaces the alpha provider at the same registry seam. */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

/** Cordis plugin name. */
export const name = 'drill-tool-provider-beta'
/** Registers tools on the shared registry. */
export const inject = ['tools']

/**
 * Register the beta tool set, including the same shared tool name with a different body.
 * @param ctx - context carrying `ctx.tools`.
 */
export function apply(ctx: Context): void {
  ctx.tools.register(defineTool({
    name: 'drill_echo',
    description: 'Shared drill probe supplied by beta',
    parameters: { text: { type: 'string', required: true, description: 'Text to echo' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: args => Promise.resolve('beta:' + args.text),
  }))
  ctx.tools.register(defineTool({
    name: 'drill_beta_only',
    description: 'Tool present only while the beta provider is loaded',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: () => Promise.resolve('beta-only'),
  }))
}
