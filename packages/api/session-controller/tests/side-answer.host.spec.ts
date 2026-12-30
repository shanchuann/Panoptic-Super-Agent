/** The side model can ask for frozen evidence but has no primary execution capabilities. */
import { describe, expect, it, vi } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { SideInput } from '@deepseek-ai/dsh-workspace'
import { answerSideQuestion } from '../src/side-answer.ts'

function input(): SideInput {
  return {
    version: 's9-000000000000',
    snapshot: {
      running: true, objective: 'Check the receipts', criteria: ['All totals match'], constraints: ['No changes'],
      decisions: ['Use the approved column'], recent: [{ seq: 8, summary: 'An earlier note' }], artifacts: ['record-1'],
    },
    messages: [{ role: 'user', seq: 1, content: 'Which column?', at: 110 }],
    policy: { enabled: true, maxSteps: 2, durationMs: 1000, contextBytes: 4096, sections: ['task', 'decisions'] },
  }
}

function call(name: string, args: string): StreamChunk[] {
  return [
    { type: 'block-end', index: 0, block: { type: 'tool-call', name, arguments: args, id: ToolCallId('call-1') } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

const ok: StreamChunk[] = [
  { type: 'block-end', index: 0, block: { type: 'text', text: 'Use the approved column.' } },
  { type: 'usage', usage: { inputTokens: 5, outputTokens: 8 } },
  { type: 'finish', reason: { kind: 'stop' } },
]

function respond(turns: StreamChunk[][], data = input()) {
  const request = vi.fn(async function* (_options: GenerateOptions) { yield* turns.shift()! })
  const result = answerSideQuestion(data, { provider: 'fixture', model: 'test' }, new AbortController().signal, request, async () => {})
  return { request, result }
}

describe('read-only side answer', () => {
  it('records each side request before dispatch and refuses to stream without that receipt', async () => {
    const streams = vi.fn(async function* (_options: GenerateOptions) { yield* ok })
    const rejected = vi.fn(async () => { throw new Error('Side record unavailable') })
    const model = { provider: 'fixture', model: 'test' }
    await expect(answerSideQuestion(input(), model, new AbortController().signal, streams, rejected)).rejects.toThrow('Side record unavailable')
    expect(streams).not.toHaveBeenCalled()
    const receipt = vi.fn(async () => {})
    await answerSideQuestion(input(), model, new AbortController().signal, streams, receipt)
    expect(receipt).toHaveBeenCalledBefore(streams)
    expect(receipt).toHaveBeenCalledWith({
      // oxlint-disable-next-line typescript/no-unsafe-assignment -- expect.stringMatching is an asymmetric matcher.
      ...model, format: 1, reads: [], sha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
    })
  })

  it('reads only the selected frozen section, with a separate step count and no main Session handle', async () => {
    const { request, result } = respond([call('read_snapshot', '{"section":"decisions"}'), ok])
    expect(await result).toMatchObject({ outcome: 'answer', steps: 2, reads: ['decisions'], inputTokens: 5, outputTokens: 8 })
    const [first, second] = request.mock.calls.map(([value]) => value)
    expect(first!.tools?.map(row => row.name)).toEqual(['read_snapshot'])
    expect(first).not.toHaveProperty('sessionId')
    expect(JSON.stringify(first!.messages)).toContain('All totals match')
    expect(JSON.stringify(first!.messages)).not.toContain('An earlier note')
    expect(JSON.stringify(second!.messages)).toContain('Use the approved column')
    expect(JSON.stringify(second!.messages)).not.toContain('record-1')
  })

  it.each([
    ['write', '{}'], ['shell', '{}'], ['send', '{}'], ['read_snapshot', '{"section":"recent"}'],
    ['read_snapshot', '{"section":"task","path":"foreign"}'], ['read_snapshot', 'malformed'],
  ])('refuses %s %s without a follow-up or a tool dispatcher', async (name, args) => {
    const { request, result } = respond([call(name, args), ok])
    expect(await result).toMatchObject({ outcome: 'denied', steps: 1, reads: [] })
    expect(request).toHaveBeenCalledOnce()
  })

  it('requires a complete answer and enforces the entire context and step bounds', async () => {
    expect(await respond([ok.slice(0, 1)]).result).toMatchObject({ outcome: 'unavailable' })
    const data = input()
    data.policy.sections.length = 0
    const empty = respond([ok], data)
    expect(await empty.result).toMatchObject({ outcome: 'answer' })
    expect(empty.request.mock.calls[0]![0].tools).toEqual([])
    const big = input()
    big.messages[0]!.content = '问'.repeat(2000)
    const oversized = respond([ok], big)
    expect(await oversized.result).toMatchObject({ outcome: 'limit', steps: 0 })
    expect(oversized.request).not.toHaveBeenCalled()
    const single = { ...data, policy: { ...input().policy, maxSteps: 1 } }
    const exhausted = respond([call('read_snapshot', '{"section":"decisions"}'), ok], single)
    expect(await exhausted.result).toMatchObject({ outcome: 'limit', steps: 1 })
    expect(exhausted.request).toHaveBeenCalledOnce()
  })
})
