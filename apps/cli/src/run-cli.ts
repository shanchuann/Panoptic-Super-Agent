/** Dispatch the selected profile, plugin manager or configuration inspector. */

import { getDshRuntimeVersion, loadLayeredEnv, StartupError } from '@deepseek-ai/dsh-app-boot'
import { configurePanopticEnvironment, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { parseDshArgs } from './args.ts'
import { reportStartupFailure } from './startup-diagnostics.ts'
import type { RunProfileOptions } from './profile-boot.ts'

/** Installation-owned dependencies supplied by a packaged CLI launcher. */
export type RunCliOptions = Pick<RunProfileOptions, 'packageManager'> & {
  /** Permit plugin commands for Desktop's existing profile; reserved for its installed carrier. */
  manageDesktopProfile?: boolean
  /** Launch against the isolated PCS data and product copy. */
  standalone?: boolean
}

/**
 * Dispatch a profile with the caller’s runtime and data directory.
 * @param options - Package runtime and Desktop profile access supplied by the installation.
 * @returns a promise that settles when the selected command mode finishes.
 */
export async function runCli(options: RunCliOptions = {}): Promise<void> {
  const version = getDshRuntimeVersion()
  const { manageDesktopProfile, standalone: productLaunch, ...profileOptions } = options
  const argv = process.argv.slice(2)
  const standaloneFlag = argv[0] === '--pcs' || argv[0] === '--panoptic'
  const standalone = productLaunch === true || standaloneFlag
  const home = standalone ? configurePanopticEnvironment() : undefined
  const invocation = parseDshArgs(standaloneFlag ? argv.slice(1) : argv, version, manageDesktopProfile, standalone)

  if (home !== undefined) {
    const { requireRestoredHome, runLocalData } = await import('./local-data.ts')
    try {
      if (invocation.mode === 'local-data') {
        const result = await runLocalData(invocation.args, home, version)
        process.stdout.write(JSON.stringify(result) + '\n')
        if (result.status !== 'ready') process.exitCode = 1
        return
      }
      await requireRestoredHome(home)
    } catch (error) {
      process.stderr.write('pcs: ' + (error instanceof Error ? error.message : 'Local data unavailable') + '\n')
      process.exitCode = 1
      return
    }
  }

  switch (invocation.mode) {
    case 'local-data':
      throw new Error('Local data operations require the standalone PCS entry point')
    case 'profile': {
      const { runProfile } = await import('./profile-boot.ts')
      try {
        await runProfile({
          environment: loadLayeredEnv('pcs', home),
          ...(home === undefined ? {} : { standaloneHome: home }),
          profile: invocation.profile,
          fromDefaultProfile: invocation.fromDefaultProfile,
          patchFiles: invocation.patches,
          args: invocation.args,
          ...profileOptions,
        })
      } catch (error) {
        if (!(error instanceof StartupError)) throw error
        await reportStartupFailure(error, { home: resolveDshHome(), version, profile: invocation.profile })
        process.exit(1)
      }
      break
    }
    case 'plugin': {
      const { runPlugin } = await import('./plugin.ts')
      process.exit(await runPlugin(invocation.profile, invocation.args, options.packageManager))
      break
    }
    case 'dump-config': {
      const { runDumpConfig } = await import('./dump-config.ts')
      await runDumpConfig(
        invocation.profile,
        invocation.defaultOnly,
        invocation.patches,
        invocation.fromDefaultProfile,
      )
      break
    }
    case 'dump-config-schema': {
      const { runDumpConfigSchema } = await import('./dump-config-schema.ts')
      await runDumpConfigSchema(invocation.profile, invocation.patches, invocation.fromDefaultProfile)
      break
    }
    default:
      invocation satisfies never
      throw new Error(`pcs: unhandled invocation mode ${JSON.stringify(invocation)}`)
  }
}
