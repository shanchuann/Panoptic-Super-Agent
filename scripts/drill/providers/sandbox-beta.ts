/** Drill sandbox provider (beta): a second SandboxProvider implementation for consumer-swap evidence. */
import { fileURLToPath } from 'node:url'
import { SandboxProvider, type ConfinedArgv, type SandboxPolicy } from '@deepseek-ai/dsh-sandbox'

const RUNNER = fileURLToPath(new URL('./sandbox-runner.mjs', import.meta.url))

/**
 * Replacement sandbox provider. It wraps argv with its own runner and declares its
 * own enforcement, denial dialect and runner-failure rule without touching consumers.
 */
export default class BetaSandboxProvider extends SandboxProvider {
  /**
   * Wrap argv for the beta runner; the generic runner executes everything after `--`.
   * @param argv - exact caller argv to execute.
   * @param policy - complete per-call file-effect policy.
   * @param signal - cancellation before wrapping.
   * @returns wrapped argv plus the beta backend facts consumers classify against.
   */
  confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
    signal?.throwIfAborted()
    return Promise.resolve({
      argv: [process.execPath, RUNNER, 'beta', '--mode', policy.mode, '--workspace', policy.workspaceRoot, '--', ...argv],
      enforcement: 'partial',
      denialSignatures: ['beta denied'],
      runnerFailureRules: [{ allowedExitCodes: [127], fatalSignatures: ['drill-sandbox-runner:'] }],
    })
  }
}
