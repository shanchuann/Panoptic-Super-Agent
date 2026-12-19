/** Local MCP peers are explicitly bound to one named tool by the machine owner. */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { z } from 'zod'

/** One local text tool per registered address. */
export const endpoint = z.object({
  id: z.string().regex(/^mcp-[a-z0-9-]{1,44}$/),
  name: z.string().min(1).max(80),
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/[a-zA-Z0-9_/-]*$/),
  tool: z.string().min(1).max(128),
  argument: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
}).strict()

/** Open a Streamable HTTP client for the lifetime of an adapter.
 * @param config - Explicit loopback endpoint and allowed tool.
 * @returns One text operation and a teardown operation.
 */
export async function openTool(config: z.infer<typeof endpoint>): Promise<{
  invoke(input: string, signal: AbortSignal): Promise<{ text: string; handle: undefined }>
  close(): Promise<void>
}> {
  const client = new Client({ name: 'pcs-workbench', version: '1' }, { capabilities: {}, versionNegotiation: { mode: 'auto' } })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { redirect: 'error' } }))
    const tool = (await client.listTools()).tools.find(entry => entry.name === config.tool)
    if (!tool) throw new Error('missing-tool')
    return {
      async invoke(input: string, signal: AbortSignal) {
        const result = await client.callTool({ name: config.tool, arguments: { [config.argument]: input } },
          { signal, toolDefinition: tool })
        if (result.isError) throw new Error('tool-failed')
        const blocks = result.content
        const text = blocks.every(block => block.type === 'text') ? blocks.map(block => block.text).join('\n') : JSON.stringify(blocks)
        return { text, handle: undefined }
      },
      close: () => client.close(),
    }
  } catch (error) {
    await client.close()
    throw error
  }
}
