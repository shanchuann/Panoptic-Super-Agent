/** Windows request-header expectations for the default snapshot composition. */
import { readFile } from 'node:fs/promises'
import { parseToolSchemasSnapshot } from '@deepseek-ai/dsh-session-snapshot'

function nameOf(schema: unknown): string {
  if (typeof schema !== 'object' || schema === null || !('name' in schema) || typeof schema.name !== 'string') {
    throw new Error('Invalid tool schema in a snapshot pin')
  }
  return schema.name
}

function withPowerShell(tools: readonly unknown[], powershell: readonly unknown[]): unknown[] {
  const other = tools.filter(schema => nameOf(schema) !== 'bash')
  if (powershell.length !== 1 || other.length !== tools.length - 1 || other.some(schema => nameOf(schema) === 'pwsh')) {
    throw new Error('Expected one Bash tool in the default pin and one PowerShell tool in the Windows pin')
  }
  const index = other.findIndex(schema => nameOf(schema) > 'pwsh')
  other.splice(index < 0 ? other.length : index, 0, ...powershell)
  return other
}

/**
 * Assemble complete Windows expectations from the default composition and the PowerShell pin.
 * @param prompt - The pinned default prompt, including every later prompt.
 * @param sets - Complete ordered tool declarations for each request header.
 * @returns Platform-specific expected headers and prompt without consulting observed output.
 */
export async function windowsSnapshotPin(prompt: string, sets: readonly unknown[][]) {
  const root = new URL('../snapshots/session/pwsh-tool-turn/', import.meta.url)
  const tools = parseToolSchemasSnapshot(await readFile(new URL('tool-schemas.expected.json', root), 'utf8'))
  const powershell = tools.initial.filter(schema => nameOf(schema) === 'pwsh')
  const instructions = await readFile(new URL('system-prompt.expected.md', root), 'utf8')
  const pwsh = instructions.split('\n').find(line => line.startsWith('Non-zero exits are reported as '))
  const bash = 'Check the [exit code: N] marker on every bash result; investigate failures before moving on.'
  if (!pwsh || !prompt.includes(bash)) throw new Error('Missing shell exit information in the prompt pins')
  return { prompt: prompt.replaceAll(bash, () => pwsh), schemaSets: sets.map(set => withPowerShell(set, powershell)) }
}
