#!/usr/bin/env node
/**
 * Shared runtime entry for the PCS launcher, Desktop and SDK processes.
 * @module @deepseek-ai/dsh/bin
 */

import { runCli } from './run-cli.ts'

export { runCli, type RunCliOptions } from './run-cli.ts'

if (import.meta.main) {
  await runCli()
}
