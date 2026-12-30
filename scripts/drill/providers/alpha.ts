/** Scripted model provider used by the X-001 provider-replacement drill (alpha variant). */
import { LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'

/** Answers every request with a deterministic alpha answer; no network or credentials are used. */
export default class AlphaProviderAdapter extends LlmAdapter {
  /**
   * @param provider - registered route owned by this adapter.
   * @returns provider display metadata for the drill route.
   */
  override providerInfo(provider: string): { id: string; name: string } {
    return { id: provider, name: 'Drill provider alpha' }
  }

  /**
   * Stream a deterministic synthetic answer.
   * @param _options - assembled request; the scripted answer ignores its contents.
   * @returns chunks describing one text answer and a normal stop.
   */
  // oxlint-disable-next-line typescript/require-await -- LlmAdapter.stream must return an AsyncIterable.
  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    const text = 'alpha-script-response'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
