/** Bounded Team timeline copies of peer messages. */
import type { TeamTimelineBlock } from './types.ts'

const fullMessageBytes = 2048
const excerptCharacters = 500

/**
 * Preserve a small message in full, or store a Unicode excerpt and a truncation block.
 * @param content - Message body without the delivery preamble.
 * @returns Timeline content; the recipient always gets the original body.
 */
export function teamTimelineContent(content: TeamTimelineBlock[]): TeamTimelineBlock[] {
  if (content.some(block => block.type === 'team-message-truncation')) return structuredClone(content)
  const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  const originalBytes = Buffer.byteLength(content.every(block => block.type === 'text') ? text : JSON.stringify(content), 'utf8')
  if (originalBytes <= fullMessageBytes) return structuredClone(content)
  const characters = Array.from(text).slice(0, excerptCharacters)
  return [
    { type: 'text', text: characters.join('') },
    { type: 'team-message-truncation', truncated: true, storedChars: characters.length, originalBytes },
  ]
}
