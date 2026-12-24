---
kind: upgrade-guide
description: "The product launcher, source scripts and plugin version flag use the PCS name."
---

# Run profiles with `pcs`

English | [中文](guide.zh.md)

## Change

The release after 0.2.1-rc.3 exposes the `pcs` executable and workspace script. Scripts that call the old `dsh` executable or workspace script need the new name. PCS uses `PCS_HOME` (default `~/.pcs`) for its profiles, settings and credentials. Launching it does not import another installation's data. The existing `@deepseek-ai/dsh` package name, plugin manifest keys, SDK runtime options and Session format remain valid.

## Migration

1. Rebuild or reinstall the CLI. Replace the program name with `pcs` in terminal shortcuts, scripts and ACP client settings. In a checkout, run `pnpm pcs acp --help`. The installed equivalent is `pcs acp --help`. Both show `Usage: pcs --profile acp`.
2. Keep your existing PCS home. To use another directory, set `PCS_HOME` to a separate path outside the previous application's data tree. Leave the other tree intact. In `pcs web`, check the selected provider and reopen a saved project task. Configure a missing provider in Settings without pasting its key into a command.
3. For an existing plugin version exception, pass `--pcs-version` with the exact runtime version. Run `pcs plugin --profile web version-exemptions` to inspect the result. The old flag is accepted for compatibility.
4. In maintainer scripts, use `pnpm run verify-pcs-package-licenses`, `pnpm run release:pcs` and `pcs-pack-vfs-image`. Reinstall workspace dependencies to refresh generated executable links.
5. The Python runtime wheel also installs `pcs`. Use it inside a dedicated Python environment with an explicit SDK `DSH_HOME`. Deactivate that environment to use the Node installation.
6. Callers of the exported profile helpers must await `initializeProfileFromDefault(...)` and `prepareProfile(...)`. PCS serializes replacements of a named profile across local processes. If the writer lock times out, check whether another initializer is still running before retrying.
