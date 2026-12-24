#!/usr/bin/env node
/** Public PCS launcher. SDK transports use the shared runtime with their own profile environment. */

import { runCli } from './run-cli.ts'

await runCli({ standalone: true })
